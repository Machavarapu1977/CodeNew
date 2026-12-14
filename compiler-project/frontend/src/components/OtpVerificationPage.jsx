import React, { useState, useEffect, useRef } from 'react'
import './OtpVerificationPage.css'

const API_BASE = 'http://127.0.0.1:8000'
const OTP_EXPIRY_SECONDS = 300  // 5 minutes
const RESEND_COOLDOWN = 60

export default function OtpVerificationPage({ email, name, role, purpose = 'signup', onSuccess, onBack }) {
  const [otp, setOtp] = useState(['', '', '', '', '', ''])
  const [loading, setLoading] = useState(false)
  const [resendLoading, setResendLoading] = useState(false)
  const [error, setError] = useState(null)
  const [success, setSuccess] = useState(null)
  const [timeLeft, setTimeLeft] = useState(OTP_EXPIRY_SECONDS)
  const [resendCooldown, setResendCooldown] = useState(RESEND_COOLDOWN)
  const inputRefs = useRef([])

  // Face verification state (required for Student signup only)
  const requiresFaceCapture = purpose === 'signup' && role !== 'Instructor'
  const [cameraActive, setCameraActive] = useState(false)
  const [cameraError, setCameraError] = useState(null)
  const [capturedFace, setCapturedFace] = useState(null)
  const [prevCapturedFace, setPrevCapturedFace] = useState(null)
  const [faceVerified, setFaceVerified] = useState(false)
  const [faceChecking, setFaceChecking] = useState(false)
  const [faceStatusMsg, setFaceStatusMsg] = useState(null)
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const streamRef = useRef(null)

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop())
      streamRef.current = null
    }
    setCameraActive(false)
  }

  const startCamera = async () => {
    setCameraError(null)
    setFaceStatusMsg(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 480 }, height: { ideal: 360 }, facingMode: 'user' },
        audio: false
      })
      streamRef.current = stream
      setCameraActive(true)
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          videoRef.current.play().catch(() => {})
        }
      }, 50)
    } catch (err) {
      setCameraError(
        err.name === 'NotAllowedError'
          ? 'Camera permission denied. Please allow camera access in your browser.'
          : 'Unable to access webcam. Ensure no other app is using it.'
      )
    }
  }

  useEffect(() => {
    if (cameraActive && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current
      videoRef.current.play().catch(() => {})
    }
  }, [cameraActive])

  useEffect(() => {
    if (requiresFaceCapture) {
      startCamera()
    }
    return () => stopCamera()
  }, [requiresFaceCapture])

  const handleCaptureFace = async () => {
    if (!videoRef.current || !canvasRef.current) return
    const video = videoRef.current
    if (video.readyState < 2 || !video.videoWidth) {
      setCameraError('Camera is still warming up. Please wait a moment and try again.')
      return
    }
    const canvas = canvasRef.current
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')

    setFaceChecking(true)
    setCameraError(null)
    setFaceStatusMsg(null)
    try {
      // Capture two frames 400ms apart for active liveness verification
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      const prevDataUrl = canvas.toDataURL('image/jpeg', 0.85)
      await new Promise(resolve => setTimeout(resolve, 400))
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85)

      const res = await fetch(`${API_BASE}/proctoring/check-face`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          image: dataUrl,
          prev_image: prevDataUrl,
          check_liveness: true,
          check_duplicate: true,
          email
        })
      })
      const data = await res.json()
      if (!res.ok || !data.face_detected) {
        setFaceVerified(false)
        setCapturedFace(null)
        setPrevCapturedFace(null)
        setCameraError(data.message || 'Face verification failed. Ensure one clear, live face is visible.')
      } else {
        setCapturedFace(dataUrl)
        setPrevCapturedFace(prevDataUrl)
        setFaceVerified(true)
        setFaceStatusMsg('Live face verified and captured!')
        stopCamera()
      }
    } catch {
      setCameraError('Could not verify face with server. Please try again.')
    } finally {
      setFaceChecking(false)
    }
  }

  const handleRetakeFace = () => {
    setCapturedFace(null)
    setPrevCapturedFace(null)
    setFaceVerified(false)
    setFaceStatusMsg(null)
    setCameraError(null)
    startCamera()
  }

  // Countdown timer
  useEffect(() => {
    if (timeLeft <= 0) return
    const id = setInterval(() => setTimeLeft(t => t - 1), 1000)
    return () => clearInterval(id)
  }, [timeLeft])

  // Resend cooldown
  useEffect(() => {
    if (resendCooldown <= 0) return
    const id = setInterval(() => setResendCooldown(c => c - 1), 1000)
    return () => clearInterval(id)
  }, [resendCooldown])

  const formatTime = (secs) => {
    const m = String(Math.floor(secs / 60)).padStart(2, '0')
    const s = String(secs % 60).padStart(2, '0')
    return `${m}:${s}`
  }

  // Handle individual OTP digit input
  const handleChange = (idx, val) => {
    const digit = val.replace(/\D/g, '').slice(-1)
    const next = [...otp]
    next[idx] = digit
    setOtp(next)
    setError(null)
    if (digit && idx < 5) {
      inputRefs.current[idx + 1]?.focus()
    }
  }

  const handleKeyDown = (idx, e) => {
    if (e.key === 'Backspace' && !otp[idx] && idx > 0) {
      inputRefs.current[idx - 1]?.focus()
    }
    if (e.key === 'ArrowLeft' && idx > 0) inputRefs.current[idx - 1]?.focus()
    if (e.key === 'ArrowRight' && idx < 5) inputRefs.current[idx + 1]?.focus()
  }

  // Handle pasting a full 6-digit code
  const handlePaste = (e) => {
    e.preventDefault()
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6)
    if (!pasted) return
    const next = [...otp]
    for (let i = 0; i < 6; i++) next[i] = pasted[i] || ''
    setOtp(next)
    inputRefs.current[Math.min(pasted.length, 5)]?.focus()
  }

  const otpString = otp.join('')

  const handleVerify = async (e) => {
    e.preventDefault()
    if (otpString.length < 6) { setError('Please enter all 6 digits.'); return }
    if (timeLeft <= 0) { setError('Code has expired. Please request a new one.'); return }
    if (requiresFaceCapture && (!faceVerified || !capturedFace)) {
      setError('Please capture and verify your face photo before activating your account.')
      return
    }

    setLoading(true)
    setError(null)
    try {
      const endpoint = purpose === 'signup'
        ? '/auth/otp/verify-signup'
        : '/auth/password-reset/verify'

      const body = purpose === 'signup'
        ? {
            email,
            otp: otpString,
            role,
            face_image: requiresFaceCapture ? capturedFace : null,
            face_prev_image: requiresFaceCapture ? prevCapturedFace : null,
          }
        : { email, otp: otpString, new_password: '' }

      const res = await fetch(`${API_BASE}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Verification failed.')

      stopCamera()
      if (purpose === 'signup') {
        onSuccess(data.access_token, { ...data.user, role })
      } else {
        onSuccess(data)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const handleResend = async () => {
    if (resendCooldown > 0) return
    setResendLoading(true)
    setError(null)
    try {
      const res = await fetch(`${API_BASE}/auth/otp/resend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, purpose }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Failed to resend.')
      setSuccess('A new code has been sent to your email.')
      setTimeLeft(OTP_EXPIRY_SECONDS)
      setResendCooldown(RESEND_COOLDOWN)
      setOtp(['', '', '', '', '', ''])
      inputRefs.current[0]?.focus()
    } catch (err) {
      setError(err.message)
    } finally {
      setResendLoading(false)
    }
  }

  return (
    <div className="otp-page-container">
      <div className="bg-decor-circle-left" />
      <div className="bg-decor-circle-right" />

      <div className="otp-card">
        {/* Back button */}
        <button className="otp-back-btn" onClick={() => { stopCamera(); onBack(); }} type="button">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M19 12H5" /><path d="m12 19-7-7 7-7" />
          </svg>
          Back
        </button>

        {/* Icon */}
        <div className="otp-icon">
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect width="20" height="16" x="2" y="4" rx="2" />
            <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
          </svg>
        </div>

        <h1 className="otp-title">{requiresFaceCapture ? 'Verify Email & Face' : 'Verify Your Email'}</h1>
        <p className="otp-subtitle">
          We sent a 6-digit code to <strong>{email}</strong>
        </p>

        {error && <div className="otp-error"><span>⚠️</span> {error}</div>}
        {success && <div className="otp-success"><span>✅</span> {success}</div>}

        {/* Timer */}
        <div className={`otp-timer ${timeLeft <= 60 ? 'otp-timer-warning' : ''}`}>
          {timeLeft > 0
            ? <>Code expires in <strong>{formatTime(timeLeft)}</strong></>
            : <span className="otp-timer-expired">Code has expired — please request a new one.</span>
          }
        </div>

        <form className="otp-form" onSubmit={handleVerify}>
          {/* 6-box OTP input */}
          <div className="otp-inputs" onPaste={handlePaste}>
            {otp.map((digit, idx) => (
              <input
                key={idx}
                ref={el => inputRefs.current[idx] = el}
                type="text"
                inputMode="numeric"
                maxLength={1}
                className={`otp-digit ${digit ? 'otp-digit-filled' : ''}`}
                value={digit}
                onChange={(e) => handleChange(idx, e.target.value)}
                onKeyDown={(e) => handleKeyDown(idx, e)}
                disabled={loading || timeLeft <= 0}
                autoFocus={idx === 0}
              />
            ))}
          </div>

          {/* Face Capture Section for Signup */}
          {requiresFaceCapture && (
            <div className="otp-face-box">
              <div className="otp-face-header">
                <span>📷 Identity Face Verification</span>
                {faceVerified && <span className="otp-face-badge-ok">✓ Verified</span>}
              </div>

              <canvas ref={canvasRef} style={{ display: 'none' }} />

              {capturedFace ? (
                <div className="otp-face-preview-wrap">
                  <img src={capturedFace} alt="Captured face" className="otp-face-img" />
                  <button type="button" className="otp-face-retake-btn" onClick={handleRetakeFace}>
                    Retake Photo
                  </button>
                </div>
              ) : cameraActive ? (
                <div className="otp-face-preview-wrap">
                  <video ref={videoRef} autoPlay playsInline muted className="otp-face-video" />
                  <button
                    type="button"
                    className="otp-face-capture-btn"
                    onClick={handleCaptureFace}
                    disabled={faceChecking}
                  >
                    {faceChecking ? 'Checking Face…' : 'Capture Face Photo'}
                  </button>
                </div>
              ) : (
                <button type="button" className="otp-face-capture-btn" onClick={startCamera}>
                  Enable Camera for Face Verification
                </button>
              )}

              {cameraError && <div className="otp-face-error">⚠️ {cameraError}</div>}
              {faceStatusMsg && <div className="otp-face-ok-msg">✅ {faceStatusMsg}</div>}
            </div>
          )}

          <button
            type="submit"
            className="otp-verify-btn"
            disabled={loading || otpString.length < 6 || timeLeft <= 0}
          >
            {loading ? <span className="spinner" /> : 'Verify & Activate Account'}
          </button>
        </form>

        {/* Resend */}
        <div className="otp-resend-row">
          <span className="otp-resend-label">Didn't receive the code?</span>
          {resendCooldown > 0
            ? <span className="otp-resend-cooldown">Resend in {resendCooldown}s</span>
            : (
              <button
                type="button"
                className="otp-resend-btn"
                onClick={handleResend}
                disabled={resendLoading}
              >
                {resendLoading ? 'Sending…' : 'Resend Code'}
              </button>
            )
          }
        </div>
      </div>
    </div>
  )
}
