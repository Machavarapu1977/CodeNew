"""
Proctoring Agent Service
Handles real-time proctoring telemetry, DOM event monitoring,
camera frame analysis for face presence and proxy candidate detection,
face liveness / clarity checks, duplicate-face detection across accounts,
and persists violation logs with customizable soft/hard severity policies.
"""
import base64
import json
import os
import threading
import cv2
import numpy as np
from datetime import datetime
from sqlalchemy.orm import Session
from models import Violation, User, TestFaceRecord

# Paths & Models
BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
YUNET_MODEL_PATH = os.path.join(BACKEND_DIR, "face_detection_yunet_2023mar.onnx")
SFACE_MODEL_PATH = os.path.join(BACKEND_DIR, "face_recognition_sface_2021dec.onnx")
YOLOX_MODEL_PATH = os.path.join(BACKEND_DIR, "yolox_s.onnx")

# Customizable Policy Thresholds
MAX_SOFT_FLAGS_BEFORE_HARD = 3
MAX_HARD_FLAGS_FOR_TERMINATION = 3
LARGE_PASTE_THRESHOLD = 50

# ── Face detection & liveness quality thresholds ──
YUNET_SCORE_THRESHOLD = 0.65        # balanced: detects real faces reliably, avoids weak ghosts
YUNET_NMS_THRESHOLD = 0.40          # merge overlapping detections aggressively
MIN_FACE_AREA_RATIO = 0.025         # primary face must be >= 2.5% of frame area
MIN_FACE_SIZE_PX = 40               # ignore faces smaller than 40x40 on scaled input
MIN_FACE_CONFIDENCE = 0.65          # post-detect per-face confidence filter
SECONDARY_FACE_CONFIDENCE = 0.78    # stricter bar for a 2nd face to trigger MULTIPLE_FACES
SECONDARY_FACE_AREA_RATIO = 0.25    # 2nd face must be >= 25% of primary face area
SIGNUP_MIN_CONFIDENCE = 0.70        # clear frontal face confidence for registration
BLUR_LAPLACIAN_THRESHOLD = 45.0     # whole-frame sharpness floor
FACE_BLUR_THRESHOLD = 55.0          # face-ROI sharpness floor
SFACE_COSINE_THRESHOLD = 0.363      # SFace cosine similarity for duplicate-face rejection
IDENTITY_MATCH_THRESHOLD = 0.32     # SFace cosine similarity for registered user verification
COCO_CELL_PHONE_CLASS_ID = 67       # COCO class index for cell phone in YOLOX
MOBILE_PHONE_CONF_THRESHOLD = 0.20  # confidence threshold for held/visible mobile phone

# Cache singleton instances + locks for thread-safe OpenCV calls
_face_detector = None
_face_recognizer = None
_object_detector = None
_yolox_grids = None
_yolox_strides = None
_detector_lock = threading.Lock()
_recognizer_lock = threading.Lock()
_object_detector_lock = threading.Lock()


def get_face_detector():
    """Lazily load and cache YuNet FaceDetectorYN with calibrated thresholds."""
    global _face_detector
    if _face_detector is None:
        if os.path.exists(YUNET_MODEL_PATH):
            try:
                _face_detector = cv2.FaceDetectorYN.create(
                    YUNET_MODEL_PATH,
                    "",
                    (320, 240),
                    score_threshold=YUNET_SCORE_THRESHOLD,
                    nms_threshold=YUNET_NMS_THRESHOLD,
                    top_k=5000
                )
            except Exception as e:
                print(f"[Proctoring] Failed to initialize YuNet detector: {e}")
                _face_detector = None
    return _face_detector


def get_face_recognizer():
    """Lazily load and cache SFace FaceRecognizerSF for embedding comparison."""
    global _face_recognizer
    if _face_recognizer is None:
        if os.path.exists(SFACE_MODEL_PATH):
            try:
                _face_recognizer = cv2.FaceRecognizerSF.create(SFACE_MODEL_PATH, "")
            except Exception as e:
                print(f"[Proctoring] Failed to initialize SFace recognizer: {e}")
                _face_recognizer = None
    return _face_recognizer


def get_object_detector():
    """Lazily load and cache YOLOX-s ONNX model + precomputed anchor grids for device detection."""
    global _object_detector, _yolox_grids, _yolox_strides
    if _object_detector is None and os.path.exists(YOLOX_MODEL_PATH):
        try:
            _object_detector = cv2.dnn.readNetFromONNX(YOLOX_MODEL_PATH)
            inp_size = 640
            grids, strides_arr = [], []
            for stride in (8, 16, 32):
                gs = inp_size // stride
                yv, xv = np.meshgrid(np.arange(gs), np.arange(gs), indexing="ij")
                g = np.stack((xv, yv), 2).reshape(1, -1, 2)
                grids.append(g)
                strides_arr.append(np.full((1, g.shape[1], 1), stride))
            _yolox_grids = np.concatenate(grids, 1)[0].astype(np.float32)
            _yolox_strides = np.concatenate(strides_arr, 1)[0].astype(np.float32)
        except Exception as e:
            print(f"[Proctoring] Failed to initialize YOLOX object detector: {e}")
            _object_detector = None
    return _object_detector


def detect_mobile_phone(frame) -> dict:
    """
    Detect unauthorized mobile phone usage in a camera frame using YOLOX-s (COCO class 67).
    Returns {"detected": bool, "confidence": float}.
    """
    net = get_object_detector()
    if net is None or frame is None or frame.size == 0:
        return {"detected": False, "confidence": 0.0}

    try:
        inp_size = 640
        h, w = frame.shape[:2]
        scale = min(inp_size / float(h), inp_size / float(w))
        nw, nh = max(1, int(w * scale)), max(1, int(h * scale))
        padded = np.full((inp_size, inp_size, 3), 114, dtype=np.uint8)
        padded[:nh, :nw] = cv2.resize(frame, (nw, nh))
        blob = padded.transpose(2, 0, 1)[None].astype(np.float32)

        with _object_detector_lock:
            net.setInput(blob)
            out = net.forward()[0]

        obj_scores = out[:, 4]
        phone_scores = obj_scores * out[:, 5 + COCO_CELL_PHONE_CLASS_ID]
        max_conf = float(np.max(phone_scores))

        return {
            "detected": max_conf >= MOBILE_PHONE_CONF_THRESHOLD,
            "confidence": round(max_conf, 3),
        }
    except Exception as e:
        print(f"[Proctoring] Mobile phone detection error: {e}")
        return {"detected": False, "confidence": 0.0}


def _resize_keep_aspect(frame, max_dim: int = 320):
    """Resize frame proportionally so max(width, height) <= max_dim without aspect distortion."""
    h, w = frame.shape[:2]
    if max(h, w) <= max_dim:
        return frame, w, h
    scale = max_dim / float(max(h, w))
    nw = max(1, int(round(w * scale)))
    nh = max(1, int(round(h * scale)))
    return cv2.resize(frame, (nw, nh)), nw, nh


def _detect_faces_safe(detector, frame):
    """Run YuNet safely under a lock with matching input size."""
    h, w = frame.shape[:2]
    with _detector_lock:
        detector.setInputSize((w, h))
        _, raw_faces = detector.detect(frame)
    return raw_faces, w, h


def _box_iou(box_a, box_b) -> float:
    """Compute Intersection over Union of two [x, y, w, h, ...] boxes."""
    ax1, ay1, aw, ah = float(box_a[0]), float(box_a[1]), float(box_a[2]), float(box_a[3])
    bx1, by1, bw, bh = float(box_b[0]), float(box_b[1]), float(box_b[2]), float(box_b[3])
    ax2, ay2 = ax1 + aw, ay1 + ah
    bx2, by2 = bx1 + bw, by1 + bh

    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    union = aw * ah + bw * bh - inter
    return inter / union if union > 0 else 0.0


def _filter_faces(faces, frame_w: int, frame_h: int):
    """
    Post-detection quality filter:
      - remove faces below MIN_FACE_CONFIDENCE, MIN_FACE_SIZE_PX, or MIN_FACE_AREA_RATIO
      - sort by confidence descending and deduplicate overlapping boxes (IoU > 0.25)
      - require secondary faces to pass SECONDARY_FACE_CONFIDENCE and SECONDARY_FACE_AREA_RATIO
        to eliminate false-positive MULTIPLE_FACES detections from shadows/posters/reflections
    """
    if faces is None or len(faces) == 0:
        return None

    frame_area = float(frame_w * frame_h)
    candidates = []
    for f in faces:
        conf = float(f[-1])
        fw, fh = float(f[2]), float(f[3])
        face_area = fw * fh
        if conf < MIN_FACE_CONFIDENCE:
            continue
        if fw < MIN_FACE_SIZE_PX or fh < MIN_FACE_SIZE_PX:
            continue
        if (face_area / frame_area) < MIN_FACE_AREA_RATIO:
            continue
        candidates.append(f)

    if not candidates:
        return None

    # Sort highest confidence first
    candidates.sort(key=lambda r: float(r[-1]), reverse=True)

    # Deduplicate overlapping boxes (same face detected twice)
    deduped = []
    for cand in candidates:
        if any(_box_iou(cand, kept) > 0.25 for kept in deduped):
            continue
        deduped.append(cand)

    if len(deduped) <= 1:
        return np.array(deduped)

    # Strict validation for secondary faces to prevent false MULTIPLE_FACES alarms
    primary = deduped[0]
    primary_area = float(primary[2]) * float(primary[3])
    primary_cx = float(primary[0]) + float(primary[2]) * 0.5
    primary_cy = float(primary[1]) + float(primary[3]) * 0.5

    validated = [primary]
    for sec in deduped[1:]:
        sec_conf = float(sec[-1])
        sec_area = float(sec[2]) * float(sec[3])
        sec_cx = float(sec[0]) + float(sec[2]) * 0.5
        sec_cy = float(sec[1]) + float(sec[3]) * 0.5
        dist = ((sec_cx - primary_cx) ** 2 + (sec_cy - primary_cy) ** 2) ** 0.5

        if sec_conf < SECONDARY_FACE_CONFIDENCE:
            continue
        if sec_area < primary_area * SECONDARY_FACE_AREA_RATIO:
            continue
        if dist < float(primary[2]) * 0.45:
            continue
        validated.append(sec)

    return np.array(validated)


# ── Liveness / Clarity helpers ───────────────────────────────────────────────

def _check_image_blur(gray_frame) -> float:
    """Return Laplacian variance (higher = sharper)."""
    return float(cv2.Laplacian(gray_frame, cv2.CV_64F).var())


def _check_face_size_ratio(face_box, frame_w: int, frame_h: int) -> float:
    """Return face area as a fraction of the frame area."""
    fw, fh = float(face_box[2]), float(face_box[3])
    return (fw * fh) / float(frame_w * frame_h)


def _decode_frame(base64_image_data: str):
    """Decode a base64 image to an OpenCV BGR frame."""
    if not base64_image_data:
        return None
    if "," in base64_image_data:
        base64_image_data = base64_image_data.split(",", 1)[1]
    image_bytes = base64.b64decode(base64_image_data)
    np_arr = np.frombuffer(image_bytes, np.uint8)
    return cv2.imdecode(np_arr, cv2.IMREAD_COLOR)


def check_image_quality(base64_image_data: str, prev_base64: str | None = None) -> dict:
    """
    Clarity + passive/active anti-spoof gate used at signup face verification.
    Checks:
      1. Decode & temporal liveness (if prev_base64 provided, reject frozen/identical frames)
      2. Face detection & count == 1 (aspect-preserving)
      3. Face-ROI & frame sharpness (blur rejection)
      4. Face-ROI brightness, contrast, specular glare, and natural color richness (anti-spoof)
      5. Face size ratio & frontal landmark alignment
    Returns {"ok": bool, "code": str, "reason": str, ...}
    """
    try:
        frame = _decode_frame(base64_image_data)
        if frame is None or frame.size == 0:
            return {"ok": False, "code": "DECODE_ERROR", "reason": "Failed to decode image."}

        # 1. Active temporal liveness check when two sequential frames are supplied
        if prev_base64:
            prev_frame = _decode_frame(prev_base64)
            if prev_frame is not None and prev_frame.shape == frame.shape:
                diff_mean = float(np.mean(cv2.absdiff(frame, prev_frame)))
                if diff_mean < 0.08:
                    return {
                        "ok": False,
                        "code": "NON_LIVE_FACE",
                        "reason": "Non-live camera feed detected (static or frozen image). Please verify using a live webcam."
                    }

        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        full_blur = _check_image_blur(gray)
        if full_blur < BLUR_LAPLACIAN_THRESHOLD:
            return {
                "ok": False,
                "code": "UNCLEAR_FACE",
                "reason": "Image is too blurry or unclear. Please hold still and ensure good lighting.",
                "blur_score": round(full_blur, 1)
            }

        # 2. Face detection (aspect-preserving)
        detector = get_face_detector()
        if detector is None:
            return {"ok": True, "code": "OK", "reason": "Face detector unavailable; accepting image.", "blur_score": round(full_blur, 1)}

        resized, rw, rh = _resize_keep_aspect(frame, max_dim=320)
        raw_faces, rw, rh = _detect_faces_safe(detector, resized)
        faces = _filter_faces(raw_faces, rw, rh)

        if faces is None or len(faces) == 0:
            return {"ok": False, "code": "NO_FACE", "reason": "No clear face detected. Please face the camera directly.", "blur_score": round(full_blur, 1)}
        if len(faces) > 1:
            return {"ok": False, "code": "MULTIPLE_FACES", "reason": "Multiple faces detected. Only one person may be in frame.", "blur_score": round(full_blur, 1)}

        face = faces[0]
        conf = float(face[-1])
        if conf < SIGNUP_MIN_CONFIDENCE:
            return {
                "ok": False,
                "code": "UNCLEAR_FACE",
                "reason": "Face is unclear or partially obscured. Please look directly into the camera in good lighting.",
                "confidence": round(conf, 3)
            }

        # 3. Face size & frontal landmark checks
        face_ratio = _check_face_size_ratio(face, rw, rh)
        if face_ratio < 0.04:
            return {"ok": False, "code": "UNCLEAR_FACE", "reason": "Face is too far from camera. Please move closer.", "face_ratio": round(face_ratio, 3)}
        if face_ratio > 0.85:
            return {"ok": False, "code": "UNCLEAR_FACE", "reason": "Face is too close to camera. Please move back slightly.", "face_ratio": round(face_ratio, 3)}

        if len(face) >= 15:
            re_x, le_x, nt_x = float(face[4]), float(face[6]), float(face[8])
            eye_dist = abs(le_x - re_x)
            if eye_dist < 14.0:
                return {"ok": False, "code": "UNCLEAR_FACE", "reason": "Face landmarks unclear. Please move closer and face forward."}
            nose_ratio = (nt_x - min(re_x, le_x)) / eye_dist
            if nose_ratio < 0.18 or nose_ratio > 0.82:
                return {"ok": False, "code": "UNCLEAR_FACE", "reason": "Please look straight at the camera for clear face verification."}

        # 4. Crop face ROI at original resolution for sharpness & anti-spoof checks
        orig_h, orig_w = frame.shape[:2]
        sx, sy = orig_w / float(rw), orig_h / float(rh)
        fx = max(0, int(round(float(face[0]) * sx)))
        fy = max(0, int(round(float(face[1]) * sy)))
        fw = max(1, int(round(float(face[2]) * sx)))
        fh = max(1, int(round(float(face[3]) * sy)))
        fx2, fy2 = min(orig_w, fx + fw), min(orig_h, fy + fh)

        face_bgr = frame[fy:fy2, fx:fx2]
        if face_bgr.size > 0:
            face_gray = cv2.cvtColor(face_bgr, cv2.COLOR_BGR2GRAY)

            # Face-ROI blur check (catches blurry face even if background is sharp)
            face_blur = _check_image_blur(face_gray)
            if face_blur < FACE_BLUR_THRESHOLD:
                return {
                    "ok": False,
                    "code": "UNCLEAR_FACE",
                    "reason": "Your face appears blurry or out of focus. Please hold still and ensure proper lighting.",
                    "blur_score": round(face_blur, 1)
                }

            # Brightness & contrast check (catches dark / washed-out / masked faces)
            face_mean = float(np.mean(face_gray))
            face_std = float(np.std(face_gray))
            if face_mean < 40.0:
                return {"ok": False, "code": "UNCLEAR_FACE", "reason": "Face lighting is too dark. Please increase lighting."}
            if face_mean > 235.0:
                return {"ok": False, "code": "NON_LIVE_FACE", "reason": "Face is overexposed or showing screen glare. Avoid backlighting or holding a screen."}
            if face_std < 20.0:
                return {"ok": False, "code": "NON_LIVE_FACE", "reason": "Face texture is too flat or washed out (possible non-live photo)."}

            # Specular glare check (phone/tablet screen reflection across face)
            glare_ratio = float(np.mean(face_gray >= 250))
            if glare_ratio > 0.18:
                return {
                    "ok": False,
                    "code": "NON_LIVE_FACE",
                    "reason": "Strong screen glare detected on face. Please capture a live camera photo, not a screen."
                }

            # Natural color richness check (rejects B&W / grayscale printed photos)
            b, g, r = cv2.split(face_bgr.astype(np.float32))
            color_diff = float(np.mean(np.abs(b - g)) + np.mean(np.abs(g - r)))
            if color_diff < 3.5:
                return {
                    "ok": False,
                    "code": "NON_LIVE_FACE",
                    "reason": "Monochrome or printed photo detected. Please verify live in natural color."
                }

        return {
            "ok": True,
            "code": "OK",
            "reason": "Live face image quality verified.",
            "blur_score": round(full_blur, 1),
            "face_ratio": round(face_ratio, 3),
            "confidence": round(conf, 3)
        }

    except Exception as e:
        print(f"[Proctoring] Image quality check error: {e}")
        return {"ok": False, "code": "ERROR", "reason": f"Quality check error: {str(e)}"}


# ── Duplicate face detection ─────────────────────────────────────────────────

def _extract_face_embedding(frame, face_box):
    """
    Given an OpenCV frame and a YuNet face detection row,
    return the 128-d SFace embedding or None.
    """
    recognizer = get_face_recognizer()
    if recognizer is None:
        return None
    try:
        with _recognizer_lock:
            aligned = recognizer.alignCrop(frame, face_box)
            embedding = recognizer.feature(aligned)
        return embedding  # shape (1, 128)
    except Exception as e:
        print(f"[Proctoring] Embedding extraction error: {e}")
        return None


def _extract_embedding_from_b64(base64_image_data: str):
    """Decode base64 image, detect primary face (aspect-preserving), and return SFace embedding or None."""
    recognizer = get_face_recognizer()
    detector = get_face_detector()
    if recognizer is None or detector is None:
        return None
    frame = _decode_frame(base64_image_data)
    if frame is None or frame.size == 0:
        return None
    resized, rw, rh = _resize_keep_aspect(frame, max_dim=320)
    raw_faces, rw, rh = _detect_faces_safe(detector, resized)
    faces = _filter_faces(raw_faces, rw, rh)
    if faces is None or len(faces) == 0:
        return None
    return _extract_face_embedding(resized, faces[0])


def check_duplicate_face(
    base64_image_data: str,
    db: Session,
    exclude_user_id: int | None = None,
    exclude_email: str | None = None
) -> dict:
    """
    Check if the face in the given image matches any existing user's
    reference_face_image. Returns {"duplicate": bool, "matched_email": str | None, ...}.
    """
    recognizer = get_face_recognizer()
    if recognizer is None:
        print("[Proctoring] SFace model not available — skipping duplicate face check.")
        return {"duplicate": False, "matched_email": None, "reason": "Face recognition model not available."}

    try:
        if get_face_detector() is None:
            return {"duplicate": False, "matched_email": None, "reason": "Face detector unavailable."}

        new_embedding = _extract_embedding_from_b64(base64_image_data)
        if new_embedding is None:
            return {"duplicate": False, "matched_email": None, "reason": "No clear face detected in submitted image."}

        query = db.query(User).filter(User.reference_face_image.isnot(None))
        if exclude_user_id is not None:
            query = query.filter(User.id != exclude_user_id)
        if exclude_email:
            query = query.filter(User.email != exclude_email.strip().lower())
        users_with_faces = query.all()

        for user in users_with_faces:
            try:
                ref_embedding = _extract_embedding_from_b64(user.reference_face_image)
                if ref_embedding is None:
                    continue

                with _recognizer_lock:
                    cosine_score = recognizer.match(new_embedding, ref_embedding, cv2.FaceRecognizerSF_FR_COSINE)
                if cosine_score >= SFACE_COSINE_THRESHOLD:
                    email = user.email
                    masked = email[0] + "***" + email[email.index("@"):] if "@" in email else "***"
                    return {
                        "duplicate": True,
                        "matched_email": masked,
                        "similarity": round(float(cosine_score), 4),
                        "reason": f"Duplicate face detected! This face is already registered to another account ({masked})."
                    }
            except Exception as inner_e:
                print(f"[Proctoring] Error comparing face with user {user.id}: {inner_e}")
                continue

        return {"duplicate": False, "matched_email": None, "reason": "No matching face found."}

    except Exception as e:
        print(f"[Proctoring] Duplicate face check error: {e}")
        return {"duplicate": False, "matched_email": None, "reason": f"Check error: {str(e)}"}


def verify_registered_face(
    base64_image_data: str,
    db: Session,
    email: str | None = None,
    student_name: str | None = None
) -> dict:
    """
    Validate a live camera frame against the User.reference_face_image captured
    during email & face verification.
    """
    user = None
    if email:
        user = db.query(User).filter(User.email == email.strip().lower()).first()
    if user is None and student_name:
        user = db.query(User).filter(User.name == student_name).first()

    if user is None or not user.reference_face_image:
        return {
            "has_registered_face": False,
            "matched": True,
            "similarity": None,
            "user_id": user.id if user else None,
            "reason": "No reference face registered for this account."
        }

    recognizer = get_face_recognizer()
    if recognizer is None or get_face_detector() is None:
        return {
            "has_registered_face": True,
            "matched": True,
            "similarity": None,
            "user_id": user.id,
            "reason": "Face recognition model unavailable; skipping identity comparison."
        }

    try:
        ref_embedding = _extract_embedding_from_b64(user.reference_face_image)
        live_embedding = _extract_embedding_from_b64(base64_image_data)
        if ref_embedding is None or live_embedding is None:
            return {
                "has_registered_face": True,
                "matched": False,
                "similarity": 0.0,
                "user_id": user.id,
                "reason": "Could not extract face features for comparison."
            }

        with _recognizer_lock:
            cosine_score = float(recognizer.match(live_embedding, ref_embedding, cv2.FaceRecognizerSF_FR_COSINE))
        matched = cosine_score >= IDENTITY_MATCH_THRESHOLD
        return {
            "has_registered_face": True,
            "matched": matched,
            "similarity": round(cosine_score, 4),
            "user_id": user.id,
            "reason": (
                "Face matches registered account identity."
                if matched
                else "Face does not match the face registered during email verification."
            )
        }
    except Exception as e:
        print(f"[Proctoring] Identity verification error: {e}")
        return {
            "has_registered_face": True,
            "matched": True,
            "similarity": None,
            "user_id": user.id,
            "reason": f"Identity check error: {e}"
        }


def record_test_face_capture(
    db: Session,
    base64_image_data: str,
    test_id: int | None = None,
    user_id: int | None = None,
    student_email: str | None = None,
    student_name: str = "Student",
    identity_matched: bool | None = None,
    similarity: float | None = None,
    status: str = "RECORDED"
) -> int | None:
    """Persist a face capture record for a candidate attempting a test."""
    if not base64_image_data:
        return None
    try:
        if user_id is None and student_email:
            u = db.query(User).filter(User.email == student_email.strip().lower()).first()
            if u:
                user_id = u.id
        rec = TestFaceRecord(
            test_id=test_id,
            user_id=user_id,
            student_email=student_email.strip().lower() if student_email else None,
            student_name=student_name or "Student",
            face_image=base64_image_data,
            identity_matched=identity_matched,
            similarity=str(similarity) if similarity is not None else None,
            status=status,
            captured_at=datetime.utcnow()
        )
        db.add(rec)
        db.commit()
        db.refresh(rec)
        return rec.id
    except Exception as e:
        print(f"[Proctoring] Failed to record test face capture: {e}")
        db.rollback()
        return None


def get_test_face_records(db: Session, test_id: int) -> list[dict]:
    """Retrieve recorded face audit metadata for a given test."""
    rows = db.query(TestFaceRecord).filter(TestFaceRecord.test_id == test_id).order_by(TestFaceRecord.captured_at.desc()).all()
    return [
        {
            "id": r.id,
            "test_id": r.test_id,
            "user_id": r.user_id,
            "student_email": r.student_email,
            "student_name": r.student_name,
            "identity_matched": r.identity_matched,
            "similarity": r.similarity,
            "status": r.status,
            "captured_at": r.captured_at.isoformat() if r.captured_at else None,
        }
        for r in rows
    ]


def analyze_camera_frame(base64_image_data: str, check_devices: bool = False) -> dict:
    """
    Decodes a base64 camera frame and evaluates for proxy candidates:
    - Camera occlusion / black frame
    - No face present (candidate away)
    - Multiple faces present (unauthorized assistance / proxy)
    - Face orientation / alignment
    Preserves aspect ratio and uses strict secondary-face validation so
    a single candidate never triggers false MULTIPLE_FACES alarms.
    """
    if not base64_image_data:
        return {
            "proxy_status": "NO_IMAGE",
            "face_count": 0,
            "message": "No camera data provided.",
            "is_violation": False
        }

    try:
        frame = _decode_frame(base64_image_data)
        if frame is None or frame.size == 0:
            return {
                "proxy_status": "DECODE_ERROR",
                "face_count": 0,
                "message": "Failed to decode camera frame.",
                "is_violation": False
            }

        # 1. Tamper / occlusion check: black or completely static frame
        std_dev = float(np.std(frame))
        mean_brightness = float(np.mean(frame))
        if std_dev < 6.0 or mean_brightness < 8.0:
            return {
                "proxy_status": "CAMERA_OCCLUDED",
                "face_count": 0,
                "confidence": 0.0,
                "message": "Camera is covered, darkened, or occluded.",
                "is_violation": True,
                "event_type": "CAMERA_TAMPER",
                "suggested_severity": "HARD"
            }

        # 2. Face detection via YuNet (aspect-preserving)
        detector = get_face_detector()
        if detector is None:
            return {
                "proxy_status": "VERIFIED_ACTIVE",
                "face_count": 1,
                "message": "Camera feed active (fallback detector).",
                "is_violation": False
            }

        resized, rw, rh = _resize_keep_aspect(frame, max_dim=320)
        raw_faces, rw, rh = _detect_faces_safe(detector, resized)

        # 3. Post-detection quality & overlap filter
        faces = _filter_faces(raw_faces, rw, rh)
        num_faces = len(faces) if faces is not None else 0

        # 4. Unauthorized mobile phone detection (only during active coding test proctoring)
        if check_devices:
            phone_res = detect_mobile_phone(frame)
            if phone_res.get("detected"):
                return {
                    "proxy_status": "MOBILE_DETECTED",
                    "face_count": num_faces,
                    "confidence": phone_res.get("confidence", 0.0),
                    "device_detected": "cell phone",
                    "message": "Mobile phone detected in camera view! Unauthorized mobile device usage is prohibited.",
                    "is_violation": True,
                    "event_type": "MOBILE_DETECTED",
                    "suggested_severity": "SOFT"
                }

        if faces is None or num_faces == 0:
            return {
                "proxy_status": "NO_FACE",
                "face_count": 0,
                "confidence": 0.0,
                "message": "No face detected in camera frame. Candidate must remain in view.",
                "is_violation": True,
                "event_type": "NO_FACE",
                "suggested_severity": "SOFT"
            }

        best_conf = float(faces[0][-1])

        if num_faces > 1:
            return {
                "proxy_status": "MULTIPLE_FACES",
                "face_count": num_faces,
                "confidence": best_conf,
                "message": f"Multiple people detected in view ({num_faces} faces). Possible proxy detected!",
                "is_violation": True,
                "event_type": "MULTIPLE_FACES",
                "suggested_severity": "SOFT"
            }

        # Single face detected — check orientation via nose/eyes landmark ratios
        is_looking_away = False
        face_info = faces[0]
        if len(face_info) >= 15:
            re_x, le_x, nt_x = float(face_info[4]), float(face_info[6]), float(face_info[8])
            eye_dist = abs(le_x - re_x)
            if eye_dist > 5:
                nose_ratio = (nt_x - min(re_x, le_x)) / eye_dist
                if nose_ratio < 0.15 or nose_ratio > 0.85:
                    is_looking_away = True

        if is_looking_away:
            return {
                "proxy_status": "LOOKING_AWAY",
                "face_count": 1,
                "confidence": best_conf,
                "message": "Candidate is looking away from the assessment screen.",
                "is_violation": True,
                "event_type": "LOOKING_AWAY",
                "suggested_severity": "SOFT"
            }

        return {
            "proxy_status": "VERIFIED_SINGLE_FACE",
            "face_count": 1,
            "confidence": round(best_conf, 2),
            "message": "Candidate verified and facing screen.",
            "is_violation": False
        }

    except Exception as e:
        print(f"[Proctoring] Camera frame analysis error: {e}")
        return {
            "proxy_status": "ERROR",
            "face_count": 0,
            "message": f"Analysis error: {str(e)}",
            "is_violation": False
        }


def record_violation(
    db: Session,
    test_id: int | None,
    student_name: str,
    event_type: str,
    details: dict | None = None,
    severity_override: str | None = None
) -> dict:
    """
    Evaluates violation against customizable policy thresholds,
    persists it into the Violations table, and calculates cumulative flags.
    """
    details_dict = details or {}

    # Query prior violations for this student and test session
    query = db.query(Violation).filter(Violation.student_name == student_name)
    if test_id is not None:
        query = query.filter(Violation.test_id == test_id)
    prior_violations = query.all()

    prior_soft_count = sum(1 for v in prior_violations if v.severity == "SOFT")
    prior_hard_count = sum(1 for v in prior_violations if v.severity == "HARD")

    # Count prior occurrences of this specific event type
    prior_same_event_count = sum(1 for v in prior_violations if v.event_type == event_type)

    # Determine Severity based on event type & threshold escalation
    if severity_override:
        severity = severity_override.upper()
    else:
        if event_type == "MULTI_DISPLAY":
            severity = "HARD"
        elif event_type == "MULTIPLE_FACES":
            # First warning is SOFT so transient detections never auto-terminate;
            # repeated confirmed detections escalate to HARD
            severity = "HARD" if prior_same_event_count >= 1 else "SOFT"
        elif event_type == "MOBILE_DETECTED":
            # First detection raises immediate warning; repeated use escalates to HARD
            severity = "HARD" if prior_same_event_count >= 1 else "SOFT"
        elif event_type == "CAMERA_TAMPER":
            severity = "HARD" if prior_same_event_count >= 1 else "SOFT"
        elif event_type == "LARGE_PASTE":
            paste_len = details_dict.get("length", 0)
            severity = "HARD" if paste_len > 120 else "SOFT"
        elif event_type in ("TAB_SWITCH", "WINDOW_BLUR"):
            # Escalate to HARD flag after 2 soft warnings
            severity = "HARD" if prior_same_event_count >= 2 else "SOFT"
        elif event_type in ("NO_FACE", "LOOKING_AWAY", "FACE_MISMATCH"):
            # Log face warnings as SOFT so face recording never blocks running/submitting code
            severity = "SOFT"
        else:
            severity = "SOFT"

    # Convert soft flag overflow into hard flags
    new_soft_count = prior_soft_count + (1 if severity == "SOFT" else 0)
    new_hard_count = prior_hard_count + (1 if severity == "HARD" else 0)

    # Check student id if exists
    user_rec = db.query(User).filter(User.name == student_name).first()
    student_id = user_rec.id if user_rec else None

    # Persist in database
    new_violation = Violation(
        test_id=test_id,
        student_name=student_name,
        student_id=student_id,
        event_type=event_type,
        severity=severity,
        details=json.dumps(details_dict),
        occurred_at=datetime.utcnow()
    )
    db.add(new_violation)
    db.commit()
    db.refresh(new_violation)

    total_violations = len(prior_violations) + 1

    # Termination check
    should_terminate = new_hard_count >= MAX_HARD_FLAGS_FOR_TERMINATION

    if should_terminate:
        status = "TERMINATE_TEST"
        message = f"Assessment terminated: {new_hard_count} hard proctoring violations reached."
    elif severity == "HARD":
        status = "HARD_FLAG"
        message = f"Critical Flag ({new_hard_count}/{MAX_HARD_FLAGS_FOR_TERMINATION}): {event_type.replace('_', ' ')} violation recorded."
    else:
        status = "SOFT_WARNING"
        message = f"Warning: {event_type.replace('_', ' ')} detected ({new_soft_count} warning{'' if new_soft_count == 1 else 's'})."

    return {
        "status": status,
        "severity": severity,
        "message": message,
        "soft_flags_count": new_soft_count,
        "hard_flags_count": new_hard_count,
        "total_violations": total_violations,
        "event_type": event_type,
        "violation_id": new_violation.id,
        "should_terminate": should_terminate
    }


def get_test_violations(db: Session, test_id: int | None = None, student_name: str | None = None) -> list[dict]:
    """Retrieves formatted list of violations for evaluation reports and dashboards."""
    query = db.query(Violation)
    if test_id is not None:
        query = query.filter(Violation.test_id == test_id)
    if student_name is not None:
        query = query.filter(Violation.student_name == student_name)
    violations = query.order_by(Violation.occurred_at.asc()).all()

    formatted = []
    for v in violations:
        meta = {}
        if v.details:
            try:
                meta = json.loads(v.details)
            except Exception:
                meta = {"raw": v.details}
        formatted.append({
            "id": v.id,
            "test_id": v.test_id,
            "student_name": v.student_name,
            "event_type": v.event_type,
            "severity": v.severity,
            "details": meta,
            "occurred_at": v.occurred_at.isoformat() if v.occurred_at else None
        })
    return formatted


def calculate_integrity_score(violations: list[dict]) -> dict:
    """Calculates an assessment integrity score from 0 to 100 based on recorded violations."""
    if not violations:
        return {
            "score": 100,
            "rating": "High Integrity",
            "badge_color": "#16a34a",
            "summary": "Verified clean session. No proctoring violations recorded."
        }

    penalty = 0
    for v in violations:
        if v.get("severity") == "HARD":
            penalty += 25
        else:
            penalty += 8

    final_score = max(0, 100 - penalty)
    if final_score >= 85:
        rating = "Good"
        badge_color = "#16a34a"
    elif final_score >= 60:
        rating = "Moderate Flags"
        badge_color = "#d97706"
    else:
        rating = "High Risk / Compromised"
        badge_color = "#dc2626"

    return {
        "score": final_score,
        "rating": rating,
        "badge_color": badge_color,
        "summary": f"{len(violations)} total event(s) logged ({sum(1 for v in violations if v.get('severity') == 'HARD')} critical)."
    }
