import React, { useState, useEffect, useRef } from 'react'
import './App.css'
import './components/InstructorDashboard.css'
import InstructorDashboard from './components/InstructorDashboard'
import EvaluationReportModal, { GreenOutlinedTick } from './components/EvaluationReportModal'
import ProctoringWidget from './components/ProctoringWidget'
import LoginPage from './components/LoginPage'
import ProctoringRulesModal from './components/ProctoringRulesModal'
import CameraPermissionModal from './components/CameraPermissionModal'
import StudentHub from './components/StudentHub'
import Editor from '@monaco-editor/react'

const starterTemplates = {
  // Added starter templates for new languages
  'C': `#include <stdio.h>\nint main() {\n    printf("Hello C\\n");\n    return 0;\n}`,
  'Shell(.sh)': `echo Hello Shell`,
  'SQL': `SELECT 'Hello SQL' AS greeting;`,

  // Existing language templates
  'Python 3': `import sys\n\ndef solve():\n    # Read input from stdin\n    # input_data = sys.stdin.read().split()\n    print("Hello World")\n\nif __name__ == "__main__":\n    solve()`,
  'JavaScript': `function solve() {\n    // Read input using readline or process.stdin\n    console.log("Hello World");\n}\n\nsolve();`,
  'Java': `import java.util.Scanner;\n\npublic class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello World");\n    }\n}`,
  'C++': `#include <iostream>\n\nint main() {\n    std::cout << "Hello World" << std::endl;\n    return 0;\n}`
};

function App() {
  // Authentication State
  const [token, setToken] = useState(() => localStorage.getItem('token') || null)
  const [user, setUser] = useState(() => {
    const saved = localStorage.getItem('user')
    return saved ? JSON.parse(saved) : null
  })

  const handleLoginSuccess = (authToken, userData) => {
    localStorage.setItem('token', authToken);
    const role = userData.role || 'Student';
    const simplifiedUser = {
      role: role,
      name: userData.name || userData.username || (role === 'Instructor' ? 'Instructor' : 'Student'),
      email: userData.email || '',
      id: userData.id
    };
    localStorage.setItem('user', JSON.stringify(simplifiedUser));
    setToken(authToken);
    setUser(simplifiedUser);
    setSelectedRole(role);
    if (role === 'Instructor') {
      setInstructorName(simplifiedUser.name);
      setPreExamStep('idle');
    } else {
      setStudentName(simplifiedUser.name);
      setIsPracticeMode(false);
      try {
        const key = `attemptedTests_${simplifiedUser.email || simplifiedUser.id || 'guest'}`;
        const raw = localStorage.getItem(key);
        setAttemptedTests(raw ? JSON.parse(raw) : []);
      } catch {
        setAttemptedTests([]);
      }
      setPreExamStep('hub');
      fetchAllData(simplifiedUser);
    }
  };

  const [code, setCode] = useState(starterTemplates['Python 3'])
  const [language, setLanguage] = useState('Python 3')
  const [stdin, setStdin] = useState('')
  const [runOutput, setRunOutput] = useState('')
  const [runError, setRunError] = useState(null)
  const [runIsCorrect, setRunIsCorrect] = useState(false)
  const [isRunning, setIsRunning] = useState(false)
  const [activeTab, setActiveTab] = useState('input')
  const [copiedKey, setCopiedKey] = useState(null)
  const [testCases, setTestCases] = useState([])
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [feedback, setFeedback] = useState({
    correct: false,
    score: '',
    status: '',
    message: 'Submit your code to see evaluation and feedback.',
    reviewPoints: [],
    show: false
  })
  const [showOutputWindow, setShowOutputWindow] = useState(false)
  const [isNavOpen, setIsNavOpen] = useState(true);
  const [selectedRole, setSelectedRole] = useState(() => {
    try {
      const saved = localStorage.getItem('user');
      return saved ? JSON.parse(saved).role : null;
    } catch {
      return null;
    }
  });
  const [instructorName, setInstructorName] = useState(() => {
    try {
      const saved = localStorage.getItem('user');
      const parsed = saved ? JSON.parse(saved) : null;
      return parsed && parsed.role === 'Instructor' ? parsed.name : '';
    } catch {
      return '';
    }
  });
  const [instructorNameInput, setInstructorNameInput] = useState('');
  const [instructorNamePending, setInstructorNamePending] = useState(false);
  const [studentName, setStudentName] = useState(() => {
    try {
      const saved = localStorage.getItem('user');
      const parsed = saved ? JSON.parse(saved) : null;
      return parsed && parsed.role === 'Student' ? parsed.name : '';
    } catch {
      return '';
    }
  });
  const [studentNameInput, setStudentNameInput] = useState('');
  const [studentNamePending, setStudentNamePending] = useState(false);
  const outputRef = useRef(null);
  const tabContentRef = useRef(null);


  const handleCopy = (text, key) => {
    if (!text) return
    navigator.clipboard.writeText(text)
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 1500)
  }

  // Question state loaded from backend
  const [questionsList, setQuestionsList] = useState([]);
  const [selectedQuestionId, setSelectedQuestionId] = useState(1);
  const [testsList, setTestsList] = useState([]);
  const [selectedTestId, setSelectedTestId] = useState(null);
  const [selectedTest, setSelectedTest] = useState(null);
  const [hasExecuted, setHasExecuted] = useState(false);
  // Timer state for student assessment (in seconds) - restored from active session if valid
  const [timeLeft, setTimeLeft] = useState(() => {
    const savedEndTime = localStorage.getItem('examEndTime');
    if (savedEndTime) {
      const remaining = Math.round((parseInt(savedEndTime, 10) - Date.now()) / 1000);
      return Math.max(0, remaining);
    }
    return 45 * 60;
  });

  // Student Exam Evaluation & Performance Tracking State
  const [solvedQuestionIds, setSolvedQuestionIds] = useState([]);
  const [questionSubmissions, setQuestionSubmissions] = useState({});
  const [examStartTime, setExamStartTime] = useState(() => {
    const savedStart = localStorage.getItem('examStartTime');
    return savedStart ? parseInt(savedStart, 10) : Date.now();
  });
  const [isExamFinished, setIsExamFinished] = useState(false);
  const [showEvaluationReport, setShowEvaluationReport] = useState(false);
  const [showFinishConfirm, setShowFinishConfirm] = useState(false);
  const [showSubmissionNote, setShowSubmissionNote] = useState(false);
  const [submissionNoteData, setSubmissionNoteData] = useState(null);
  const [isPracticeMode, setIsPracticeMode] = useState(false);
  const [attemptedTests, setAttemptedTests] = useState(() => {
    try {
      const savedUser = localStorage.getItem('user');
      const parsed = savedUser ? JSON.parse(savedUser) : null;
      const key = `attemptedTests_${parsed?.email || parsed?.id || 'guest'}`;
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const saveAttemptToHistory = (attemptRecord) => {
    setAttemptedTests((prev) => {
      const updated = [attemptRecord, ...prev];
      try {
        const key = `attemptedTests_${user?.email || user?.id || 'guest'}`;
        localStorage.setItem(key, JSON.stringify(updated));
      } catch { }
      return updated;
    });
  };

  // Pre-exam flow: rules → camera permissions → exam → hub
  // 'idle' | 'rules' | 'camera' | 'ready' | 'hub'
  const [preExamStep, setPreExamStep] = useState(() => {
    try {
      const savedUser = localStorage.getItem('user');
      const parsed = savedUser ? JSON.parse(savedUser) : null;
      if (parsed && parsed.role === 'Student') {
        return localStorage.getItem('activeTestId') ? 'ready' : 'hub';
      }
    } catch { }
    return 'idle';
  });
  const [pendingTestInfo, setPendingTestInfo] = useState(null); // test object queued before pre-exam flow

  // Student Mock Test Creation Modal State
  const [isStudentTestModalOpen, setIsStudentTestModalOpen] = useState(false);
  const [allBankQuestions, setAllBankQuestions] = useState([]);
  const [filteredBankQuestions, setFilteredBankQuestions] = useState([]);
  const [vectorSearchQuery, setVectorSearchQuery] = useState('');
  const [filterTopic, setFilterTopic] = useState('All');
  const [filterDifficulty, setFilterDifficulty] = useState('All');
  const [isSearchingVector, setIsSearchingVector] = useState(false);
  const [newTestTitle, setNewTestTitle] = useState('');
  const [newTestDuration, setNewTestDuration] = useState(45);
  const [newTestMarks, setNewTestMarks] = useState(100);
  const [newTestDescription, setNewTestDescription] = useState('');
  const [autoGenTopic, setAutoGenTopic] = useState('All');
  const [autoGenDifficulty, setAutoGenDifficulty] = useState('All');
  const [autoGenNumQuestions, setAutoGenNumQuestions] = useState(3);
  const [isCreatingTest, setIsCreatingTest] = useState(false);
  const [autoGenError, setAutoGenError] = useState('');

  // Exam countdown timer
  const [isFullscreen, setIsFullscreen] = useState(Boolean(document.fullscreenElement));

  const enterFullscreen = () => {
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => { });
      }
    } catch { }
  };

  const exitFullscreen = () => {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => { });
      }
    } catch { }
  };

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (selectedRole !== 'Student' || isExamFinished || isPracticeMode || preExamStep !== 'ready') return;

    // Tick every second using wall-clock synchronization
    const timer = setInterval(() => {
      const savedEndTime = localStorage.getItem('examEndTime');
      if (savedEndTime) {
        const remaining = Math.round((parseInt(savedEndTime, 10) - Date.now()) / 1000);
        if (remaining <= 0) {
          clearInterval(timer);
          setTimeLeft(0);
        } else {
          setTimeLeft(remaining);
        }
      } else {
        setTimeLeft(prev => {
          if (prev <= 1) {
            clearInterval(timer);
            return 0;
          }
          return prev - 1;
        });
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [selectedRole, isExamFinished, isPracticeMode, preExamStep]);

  // When timer reaches 0 during an active student exam, trigger auto-submit
  useEffect(() => {
    if (selectedRole === 'Student' && !isExamFinished && !isPracticeMode && preExamStep === 'ready' && timeLeft === 0) {
      handleConfirmFinishExam(true);
    }
  }, [timeLeft, selectedRole, isExamFinished, isPracticeMode, preExamStep]);

  const formatTime = (totalSeconds) => {
    const validSec = Math.max(0, Math.floor(totalSeconds || 0));
    const hrs = Math.floor(validSec / 3600);
    const mins = Math.floor((validSec % 3600) / 60);
    const secs = validSec % 60;
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const calculateTimeTakenSeconds = () => {
    const totalAllottedSec = (selectedTest?.duration_minutes || 45) * 60;
    const elapsedFromTimer = totalAllottedSec - timeLeft;
    if (elapsedFromTimer > 0) return Math.min(elapsedFromTimer, totalAllottedSec);
    if (examStartTime) {
      const elapsedFromStart = Math.round((Date.now() - examStartTime) / 1000);
      if (elapsedFromStart > 0) return Math.min(elapsedFromStart, totalAllottedSec);
    }
    return 60;
  };

  const handleFinishExamClick = () => {
    setShowFinishConfirm(true);
  };

  const handleProctoringTermination = (reason) => {
    handleConfirmFinishExam(true);
  };

  const handleConfirmFinishExam = async (isAutoSubmit = false) => {
    setShowFinishConfirm(false);
    const API_BASE = 'http://127.0.0.1:8000';
    const targetTestId = selectedTestId || selectedTest?.id || 1;
    const timeTaken = calculateTimeTakenSeconds();

    // Capture snapshot before clearing state
    const solvedSnap = [...solvedQuestionIds];
    const questionsSnap = [...questionsList];
    const submissionsSnap = { ...questionSubmissions };
    const testSnap = selectedTest;
    const studentSnap = studentName || user?.name || 'Student';
    const durationSnap = selectedTest?.duration_minutes || 45;

    try {
      const payload = {
        test_id: targetTestId,
        student_name: studentSnap,
        solved_questions: solvedQuestionIds,
        question_submissions: questionSubmissions,
        time_taken_seconds: timeTaken
      };

      const res = await fetch(`${API_BASE}/tests/${targetTestId}/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      let noteText = isAutoSubmit
        ? "Time's up! Your assessment has been automatically submitted."
        : 'Your test has been successfully submitted and finalized!';
      let integrityReport = null;
      let violationsList = [];
      if (res.ok) {
        const data = await res.json();
        if (data.note) noteText = data.note;
        if (data.integrity_report) integrityReport = data.integrity_report;
        if (data.violations) violationsList = data.violations;
      }

      // Fetch violations separately if not included in finish response
      if (!integrityReport) {
        try {
          const vRes = await fetch(
            `${API_BASE}/tests/${targetTestId}/violations?student_name=${encodeURIComponent(studentSnap)}`
          );
          if (vRes.ok) {
            const vData = await vRes.json();
            integrityReport = vData.integrity_report || null;
            violationsList = vData.violations || [];
          }
        } catch (_) { /* violations fetch is non-critical */ }
      }

      const attemptData = {
        attemptId: `att_${Date.now()}`,
        testId: targetTestId,
        completedAt: new Date().toISOString(),
        noteText,
        solvedCount: solvedSnap.length,
        totalQuestions: questionsSnap.length,
        timeTakenSeconds: timeTaken,
        // snapshot all data needed to show the eval report afterward
        questions: questionsSnap,
        solvedQuestionIds: solvedSnap,
        questionSubmissions: submissionsSnap,
        testInfo: testSnap,
        studentName: studentSnap,
        totalDurationMinutes: durationSnap,
        integrityReport,
        violations: violationsList
      };
      saveAttemptToHistory(attemptData);
      setSubmissionNoteData(attemptData);
      setShowSubmissionNote(true);
    } catch (err) {
      console.error('Error finishing test:', err);
      const fallbackAttempt = {
        attemptId: `att_${Date.now()}`,
        testId: targetTestId,
        completedAt: new Date().toISOString(),
        noteText: isAutoSubmit
          ? "Time's up! Your test has been submitted."
          : 'Your test has been submitted successfully!',
        solvedCount: solvedQuestionIds.length,
        totalQuestions: questionsList.length,
        timeTakenSeconds: timeTaken,
        questions: questionsList,
        solvedQuestionIds: [...solvedQuestionIds],
        questionSubmissions: { ...questionSubmissions },
        testInfo: selectedTest,
        studentName: studentSnap,
        totalDurationMinutes: selectedTest?.duration_minutes || 45
      };
      saveAttemptToHistory(fallbackAttempt);
      setSubmissionNoteData(fallbackAttempt);
      setShowSubmissionNote(true);
    } finally {
      exitFullscreen();
      // Mark exam as finished and clear active test from storage
      setIsExamFinished(true);
      setSelectedTestId(null);
      setSelectedTest(null);
      localStorage.removeItem('activeTestId');
      localStorage.removeItem('activeTest');
      localStorage.removeItem('examStartTime');
      localStorage.removeItem('examEndTime');
    }
  };

  // Called when student dismisses the submission note and wants to go back to tests & practice hub
  const handleDismissSubmissionNote = () => {
    setShowSubmissionNote(false);
    setSubmissionNoteData(null);
    setIsExamFinished(false);
    setIsPracticeMode(false);
    setPreExamStep('hub');
  };

  // Called when student wants to see the detailed report from the submission note
  const handleViewReportFromNote = () => {
    setShowSubmissionNote(false);
    setShowEvaluationReport(true);
  };

  const [question, setQuestion] = useState({
    number: 1,
    title: '',
    description: '',
    constraints: '',
    inputFormat: '',
    outputFormat: '',
    sampleInput: '',
    sampleOutput: ''
  });

  const handleTestSelect = (testObj, forceNew = false) => {
    if (!testObj) return;
    setSelectedTestId(testObj.id);
    setSelectedTest(testObj);
    localStorage.setItem('activeTestId', testObj.id.toString());
    localStorage.setItem('activeTest', JSON.stringify(testObj));
    setIsExamFinished(false);
    setShowEvaluationReport(false);

    const savedEndTime = localStorage.getItem('examEndTime');
    const savedActiveId = localStorage.getItem('activeTestId');
    const isSameActiveTest = savedActiveId && parseInt(savedActiveId, 10) === testObj.id;

    if (!forceNew && isSameActiveTest && savedEndTime) {
      // Resume active session
      const remaining = Math.max(0, Math.round((parseInt(savedEndTime, 10) - Date.now()) / 1000));
      setTimeLeft(remaining);
      const savedStart = localStorage.getItem('examStartTime');
      if (savedStart) {
        setExamStartTime(parseInt(savedStart, 10));
      }
    } else {
      // Initialize fresh assessment session
      setSolvedQuestionIds([]);
      setQuestionSubmissions({});
      const durationSec = (testObj.duration_minutes || 45) * 60;
      const now = Date.now();
      setExamStartTime(now);
      setTimeLeft(durationSec);
      localStorage.setItem('examStartTime', now.toString());
      localStorage.setItem('examEndTime', (now + durationSec * 1000).toString());
    }

    if (testObj.questions && testObj.questions.length > 0) {
      setQuestionsList(testObj.questions);
      loadQuestion(testObj.questions[0].id, testObj.questions, 0);
    }
  };

  const handleStartStudentExam = (name = studentName) => {
    setIsExamFinished(false);
    setSelectedRole('Student');
    const finalName = name || studentName || user?.name || 'Student';
    setStudentName(finalName);
    setUser(prev => ({ ...(prev || {}), name: finalName, role: 'Student' }));
    if (!selectedTest && testsList.length > 0) {
      handleTestSelect(testsList[0], false);
    }
  };

  const loadQuestion = (qId, customList = null, indexOverride = null) => {
    const API_BASE = 'http://127.0.0.1:8000';
    const activeList = (customList && customList.length > 0) ? customList : questionsList;

    const foundIdx = (indexOverride !== null && indexOverride !== undefined && indexOverride !== -1)
      ? indexOverride
      : activeList.findIndex(q => q.id === qId);

    const targetQ = activeList[foundIdx !== -1 ? foundIdx : 0];
    const displayNum = foundIdx !== -1 ? foundIdx + 1 : 1;
    const targetId = targetQ ? targetQ.id : qId;

    setSelectedQuestionId(targetId);
    setFeedback(prev => ({ ...prev, show: false }));
    setRunOutput('');
    setRunError(null);
    setHasExecuted(false);

    // Restore previous submission state if already submitted
    const savedSub = questionSubmissions[targetId];
    if (savedSub) {
      if (savedSub.lastCode) setCode(savedSub.lastCode);
      if (savedSub.testCases) setTestCases(savedSub.testCases);
      setFeedback({
        correct: savedSub.isSolved,
        score: savedSub.score || '',
        status: savedSub.status || '',
        message: savedSub.isSolved ? '✓ Question solved successfully!' : `Status: ${savedSub.status}`,
        reviewPoints: [],
        show: true
      });
    }

    if (targetQ) {
      const sampleIn = targetQ.sampleInput ?? targetQ.sample_input ?? '';
      setQuestion({
        number: displayNum,
        title: targetQ.title ?? '',
        description: targetQ.description ?? '',
        constraints: targetQ.constraints ?? '',
        inputFormat: targetQ.inputFormat ?? targetQ.input_format ?? '',
        outputFormat: targetQ.outputFormat ?? targetQ.output_format ?? '',
        sampleInput: sampleIn,
        sampleOutput: targetQ.sampleOutput ?? targetQ.sample_output ?? ''
      });
      if (!savedSub) {
        setCode(starterTemplates[language] || '');
      }
      setStdin(sampleIn);
    }

    fetch(`${API_BASE}/questions/${targetId}`)
      .then((res) => res.ok ? res.json() : null)
      .then((data) => {
        if (!data) return;
        const sampleIn = data.sample_input ?? data.sampleInput ?? targetQ?.sample_input ?? '';
        setQuestion({
          number: displayNum,
          title: data.title ?? targetQ?.title ?? '',
          description: data.description ?? targetQ?.description ?? '',
          constraints: data.constraints ?? targetQ?.constraints ?? '',
          inputFormat: data.input_format ?? data.inputFormat ?? targetQ?.inputFormat ?? '',
          outputFormat: data.output_format ?? data.outputFormat ?? targetQ?.outputFormat ?? '',
          sampleInput: sampleIn,
          sampleOutput: data.sample_output ?? data.sampleOutput ?? targetQ?.sampleOutput ?? ''
        });
        // Sync the stdin state so it reflects the sample input from the DB.
        setStdin(sampleIn);
      })
      .catch((err) => console.error('Failed to load question:', err));
  };

  // Fetch tests and question bank from backend
  const fetchAllData = (targetUser = user) => {
    const API_BASE = 'http://127.0.0.1:8000';
    const testsUrl =
      targetUser?.role === 'Student' && targetUser?.id
        ? `${API_BASE}/tests?created_by_user_id=${targetUser.id}`
        : `${API_BASE}/tests`;

    // Fetch tests
    fetch(testsUrl)
      .then((res) => res.ok ? res.json() : [])
      .then((data) => {
        const list = Array.isArray(data) ? data : [];
        setTestsList(list);
        const savedActiveId = localStorage.getItem('activeTestId');
        if (savedActiveId && list.length > 0) {
          const targetTest = list.find(t => t.id === parseInt(savedActiveId, 10));
          if (targetTest) handleTestSelect(targetTest);
        }
      })
      .catch((err) => console.error('Failed to load tests:', err));

    // Fetch question bank
    fetch(`${API_BASE}/questions`)
      .then((res) => res.ok ? res.json() : [])
      .then((qData) => {
        if (Array.isArray(qData) && qData.length > 0) {
          setAllBankQuestions(qData);
          setFilteredBankQuestions(qData);
          if (!selectedTest) {
            setQuestionsList(qData);
            loadQuestion(qData[0].id, qData, 0);
          }
        }
      })
      .catch((err) => console.error('Failed to load questions:', err));
  };

  useEffect(() => {
    fetchAllData();
  }, []);

  // Filter or Pinecone Vector Search questions for Student Test creation
  const handlePerformVectorSearch = async (query = vectorSearchQuery, topic = filterTopic, diff = filterDifficulty) => {
    const API_BASE = 'http://127.0.0.1:8000';
    setIsSearchingVector(true);
    try {
      const res = await fetch(`${API_BASE}/questions/vector-search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: query || '',
          top_k: 30,
          topic: topic !== 'All' ? topic : null,
          difficulty: diff !== 'All' ? diff : null
        })
      });

      if (res.ok) {
        const matches = await res.json();
        if (Array.isArray(matches) && matches.length > 0) {
          const matchIds = new Set(matches.map(m => m.id));
          const matchedQs = allBankQuestions.filter(q => matchIds.has(q.id));
          setFilteredBankQuestions(matchedQs.length > 0 ? matchedQs : allBankQuestions);
        } else {
          // Client filter fallback
          let filtered = [...allBankQuestions];
          if (topic !== 'All') filtered = filtered.filter(q => q.topic === topic);
          if (diff !== 'All') filtered = filtered.filter(q => q.difficulty === diff);
          if (query.trim()) {
            const lower = query.toLowerCase();
            filtered = filtered.filter(q => (q.title && q.title.toLowerCase().includes(lower)) || (q.description && q.description.toLowerCase().includes(lower)));
          }
          setFilteredBankQuestions(filtered);
        }
      } else {
        let filtered = [...allBankQuestions];
        if (topic !== 'All') filtered = filtered.filter(q => q.topic === topic);
        if (diff !== 'All') filtered = filtered.filter(q => q.difficulty === diff);
        setFilteredBankQuestions(filtered);
      }
    } catch (err) {
      console.warn('Vector search fallback:', err);
      let filtered = [...allBankQuestions];
      if (topic !== 'All') filtered = filtered.filter(q => q.topic === topic);
      if (diff !== 'All') filtered = filtered.filter(q => q.difficulty === diff);
      setFilteredBankQuestions(filtered);
    } finally {
      setIsSearchingVector(false);
    }
  };

  const toggleStudentTestQuestion = (qId) => {
    setNewTestSelectedQIds(prev =>
      prev.includes(qId) ? prev.filter(id => id !== qId) : [...prev, qId]
    );
  };

  const handleSelectAllStudentQuestions = (e) => {
    if (e.target.checked) {
      setNewTestSelectedQIds(filteredBankQuestions.map(q => q.id));
    } else {
      setNewTestSelectedQIds([]);
    }
  };

  const handleAutoGenerateTest = async (e) => {
    e.preventDefault();
    setAutoGenError('');
    setIsCreatingTest(true);
    const API_BASE = 'http://127.0.0.1:8000';
    const now = new Date();
    const dateLabel = now.toLocaleDateString('en-IN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const titleToSend = newTestTitle.trim() || `Mock Test – ${dateLabel}`;
    try {
      const payload = {
        title: titleToSend,
        description: newTestDescription.trim(),
        duration_minutes: Number(newTestDuration) || 45,
        total_marks: Number(newTestMarks) || 100,
        num_questions: Number(autoGenNumQuestions) || 3,
        topic: autoGenTopic !== 'All' ? autoGenTopic : null,
        difficulty: autoGenDifficulty !== 'All' ? autoGenDifficulty : null,
      };
      const authToken = token || localStorage.getItem('token');
      const res = await fetch(`${API_BASE}/tests/auto-generate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setAutoGenError(err.detail || 'Failed to generate test. Please add more questions to the bank.');
        return false;
      }
      const createdTest = await res.json();
      setTestsList(prev => [createdTest, ...prev]);
      handleTestSelect(createdTest, true);
      setIsStudentTestModalOpen(false);
      // Reset form
      setNewTestTitle('');
      setNewTestDescription('');
      setAutoGenTopic('All');
      setAutoGenDifficulty('All');
      setAutoGenNumQuestions(3);
      return true;
    } catch (err) {
      console.error('Error auto-generating mock test:', err);
      setAutoGenError('Failed to generate test. Check the question bank has enough questions.');
      return false;
    } finally {
      setIsCreatingTest(false);
    }
  };


  const handleQuestionSelectChange = (e) => {
    const qId = parseInt(e.target.value, 10);
    if (qId) {
      const idx = questionsList.findIndex(q => q.id === qId);
      loadQuestion(qId, questionsList, idx);
    }
  };

  useEffect(() => {
    if (outputRef.current && !isRunning) {
      outputRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [isRunning, runOutput, runError]);

  useEffect(() => {
    if (activeTab === 'input' && tabContentRef.current) {
      tabContentRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [activeTab]);

  // Map UI language label to backend language identifier
  const languageMap = (label) => {
    if (/python/i.test(label)) return 'python';
    if (/javascript/i.test(label)) return 'javascript';
    if (/java/i.test(label)) return 'java';
    if (/c\+\+/i.test(label)) return 'cpp'; // made case‑insensitive
    if (/shell\(\.sh\)/i.test(label)) return 'bash';
    if (/sql/i.test(label)) return 'sql';
    return label.toLowerCase();
  };
  // Map UI language label to backend language ID (as defined in backend/config/language_map.json)
  const languageIdMap = {
    'Python 3': 71,
    'C': 50,
    'C++': 54,
    'Java': 62,
    'JavaScript': 63,
    'Shell(.sh)': 58,
    'SQL': 70,
    // Add more mappings if needed
  };


  // Map UI language label to Monaco editor language string
  const monacoLanguageMap = (label) => {
    if (!label) return 'plaintext';
    const l = label.toLowerCase();
    if (l.includes('python')) return 'python';
    if (l.includes('javascript') || l === 'js') return 'javascript';
    if (l.includes('c++') || l.includes('cpp')) return 'cpp';
    if (l === 'c') return 'c';
    if (l.includes('java')) return 'java';
    if (l.includes('shell') || l.includes('sh') || l.includes('bash')) return 'shell';
    if (l.includes('sql')) return 'sql';
    return l;
  };

  // Handle language dropdown changes, load starter template if appropriate
  const handleLanguageChange = (e) => {
    const newLang = e.target.value;
    setLanguage(newLang);
    setFeedback(prev => ({ ...prev, show: false }));
    // Always load the starter template for the selected language
    setCode(starterTemplates[newLang] || '');
  };

  console.log('Current state - code:', code, 'stdin:', stdin, 'language:', language);

  const handleRun = async () => {
    console.log('Run button clicked');
    setShowOutputWindow(true);
    setRunOutput('');
    setRunError(null);
    setRunIsCorrect(false);
    setIsRunning(true);
    setHasExecuted(true);
    setActiveTab('input');
    setFeedback(prev => ({ ...prev, show: false }));
    const qTargetId = selectedQuestionId || question.number;
    const payload = {
      language: languageMap(language),
      code: code,
      input: question.sampleInput || stdin || '',
      question_id: qTargetId,
      questionId: qTargetId,
    };
    console.log('Payload being sent:', payload);
    try {
      const API_BASE = 'http://127.0.0.1:8000';
      const res = await fetch(`${API_BASE}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      console.log('Fetch response status:', res.status);
      if (!res.ok) {
        const errText = await res.text();
        console.error('Run API error:', res.status, errText);
        setRunError(`HTTP ${res.status}: ${errText}`);
        return;
      }
      const data = await res.json();
      console.log('Response data:', data);
      setRunOutput(data?.output ?? '');
      setRunError(data?.error ?? null);
      setRunIsCorrect(data?.is_correct ?? false);
    } catch (e) {
      console.error('Fetch error:', e);
      setRunError(String(e));
    } finally {
      setIsRunning(false);
    }
  }


  const handleSubmit = async () => {
    console.log('Submit button clicked');
    setShowOutputWindow(true);
    setIsSubmitting(true);
    setHasExecuted(true);
    const qTargetId = selectedQuestionId || question.number;
    try {
      const API_BASE = 'http://127.0.0.1:8000';
      const payload = {
        question_id: qTargetId,
        language_id: languageIdMap[language] ?? 71,
        source_code: code
      };

      const res = await fetch(`${API_BASE}/submit/questions/${qTargetId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        throw new Error(`HTTP error ${res.status}`);
      }

      const data = await res.json();
      console.log('Submit response:', data);

      const isPassed = Boolean(data.passed);
      const passedTc = data.test_cases ? data.test_cases.filter(tc => tc.result === 'Accepted' || tc.result === 'Passed').length : (isPassed ? 5 : 0);
      const totalTc = data.test_cases ? data.test_cases.length : 5;
      const parsedScore = data.score ? parseInt(data.score, 10) : (isPassed ? 10 : 0);

      // Mark this question as solved with the green outlined tick mark!
      if (isPassed) {
        setSolvedQuestionIds(prev => prev.includes(qTargetId) ? prev : [...prev, qTargetId]);
      }

      // Record question submission details for the detailed evaluation report
      setQuestionSubmissions(prev => ({
        ...prev,
        [qTargetId]: {
          isSolved: isPassed,
          status: data.status,
          score: data.score,
          scoreValue: isNaN(parsedScore) ? (isPassed ? 10 : 0) : parsedScore,
          testCases: data.test_cases || [],
          passedTestCases: passedTc,
          totalTestCases: totalTc,
          lastCode: code,
          language: language,
          attempts: (prev[qTargetId]?.attempts || 0) + 1,
          submittedAt: Date.now()
        }
      }));

      // Update states
      setTestCases(data.test_cases || []);
      setFeedback({
        correct: isPassed,
        score: data.score,
        status: data.status,
        message: data.feedback,
        reviewPoints: data.review_points || [],
        show: true
      });

      // Automatically shift active tab to Test Cases (Submit)
      setActiveTab('tests');

    } catch (e) {
      console.error('Submit error:', e);
      alert('Submission failed: ' + String(e));
    } finally {
      setIsSubmitting(false);
    }
  };

  const navigation = {
    current: 1,
    total: 1,
    section: 'Section C - Coding',
    answered: 1,
    score: 10,
    maxScore: 10
  }



  // Shared logout handler (defined before the role renders)
  const handleLogout = () => {
    exitFullscreen();
    setSelectedRole(null);
    setInstructorName('');
    setInstructorNameInput('');
    setInstructorNamePending(false);
    setStudentName('');
    setStudentNameInput('');
    setStudentNamePending(false);
    setIsExamFinished(false);
    setPreExamStep('idle');
    setPendingTestInfo(null);
    sessionStorage.removeItem('proctoringVerified');
    setUser(null);
    setToken(null);
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    localStorage.removeItem('activeTestId');
    localStorage.removeItem('activeTest');
    localStorage.removeItem('examStartTime');
    localStorage.removeItem('examEndTime');
  };

  // ── 1. Auth gate: show LoginPage if not logged in ─────────────────────────
  if (!user || !token) {
    return <LoginPage onLoginSuccess={handleLoginSuccess} />;
  }

  // ── 2. Pre-exam flow for Students: Rules → Camera ─────────────────────────
  if (selectedRole === 'Student' && preExamStep === 'rules') {
    return (
      <ProctoringRulesModal
        testInfo={pendingTestInfo || selectedTest}
        studentName={studentName || user?.name}
        onAccept={() => setPreExamStep('camera')}
        onBack={() => {
          handleLogout();
        }}
      />
    );
  }

  if (selectedRole === 'Student' && preExamStep === 'camera') {
    return (
      <CameraPermissionModal
        userEmail={user?.email}
        studentName={studentName || user?.name}
        testId={pendingTestInfo?.id || selectedTest?.id}
        onPermissionsGranted={() => {
          sessionStorage.setItem('proctoringVerified', 'true');
          const tInfo = pendingTestInfo;
          setPendingTestInfo(null);
          setPreExamStep('ready');
          enterFullscreen();
          if (tInfo) {
            handleTestSelect(tInfo, true);
          } else if (selectedTest) {
            handleTestSelect(selectedTest, false);
          }
        }}
        onBack={() => setPreExamStep('rules')}
      />
    );
  }

  // Fallback if role is not resolved
  if (!selectedRole) {
    if (user?.role) {
      setSelectedRole(user.role);
    }
    return null;
  }

  // ── Dashboards ───────────────────────────────────────────────────────────
  const demoUser = {
    name: (selectedRole === 'Instructor' ? instructorName : studentName) || user?.name || (selectedRole === 'Instructor' ? 'Instructor' : 'Student'),
    role: selectedRole,
    email: user?.email || ''
  };

  if (selectedRole === 'Instructor') {
    return <InstructorDashboard user={demoUser} onLogout={handleLogout} />;
  }

  if (selectedRole === 'Student' && preExamStep === 'hub') {
    return (
      <>
        <StudentHub
          user={demoUser}
          testsList={testsList}
          attemptedTests={attemptedTests}
          onStartTest={(testObj) => {
            setIsPracticeMode(false);
            setIsExamFinished(false);
            setPendingTestInfo(testObj);
            setPreExamStep('rules');
          }}
          onCreateTestClick={() => {
            setFilteredBankQuestions(allBankQuestions);
            setIsStudentTestModalOpen(true);
          }}
          onViewAttemptReport={(attempt) => {
            setSubmissionNoteData(attempt);
            setShowEvaluationReport(true);
          }}
          onStartPracticeProblem={(problemObj, allProblems) => {
            setIsPracticeMode(true);
            setIsExamFinished(false);
            setSelectedTest(null);
            setSelectedTestId(null);
            const list = allProblems && allProblems.length > 0 ? allProblems : [problemObj];
            const idx = Math.max(0, list.findIndex(q => q.id === problemObj.id));
            setQuestionsList(list);
            loadQuestion(problemObj.id, list, idx);
            setPreExamStep('ready');
          }}
          onLogout={handleLogout}
        />
        <EvaluationReportModal
          isOpen={showEvaluationReport}
          onClose={() => {
            setShowEvaluationReport(false);
            setSubmissionNoteData(null);
          }}
          testInfo={submissionNoteData?.testInfo || null}
          questions={submissionNoteData?.questions || []}
          solvedQuestionIds={submissionNoteData?.solvedQuestionIds || []}
          questionSubmissions={submissionNoteData?.questionSubmissions || {}}
          timeTakenSeconds={submissionNoteData?.timeTakenSeconds || 0}
          totalDurationMinutes={submissionNoteData?.totalDurationMinutes || 45}
          studentName={submissionNoteData?.studentName || demoUser.name}
          integrityReport={submissionNoteData?.integrityReport || null}
          violations={submissionNoteData?.violations || []}
          onRetakeOrNewTest={() => {
            setShowEvaluationReport(false);
            if (submissionNoteData?.testInfo) {
              setIsPracticeMode(false);
              setIsExamFinished(false);
              setPendingTestInfo(submissionNoteData.testInfo);
              setPreExamStep('rules');
            } else {
              setIsStudentTestModalOpen(true);
            }
          }}
        />
        {isStudentTestModalOpen && (
          <div className="id-modal-overlay" onClick={() => setIsStudentTestModalOpen(false)}>
            <div className="id-modal-card id-modal-card--wide" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '580px' }}>
              <div className="id-modal-header">
                <div className="id-modal-title-group">
                  <div className="id-tmpl-icon">⚡</div>
                  <div>
                    <h3 className="id-modal-heading">Auto-Generate Mock Test</h3>
                    <p className="id-modal-subheading">Pick presets or customize your assessment</p>
                  </div>
                </div>
                <button className="id-modal-close" onClick={() => setIsStudentTestModalOpen(false)}>×</button>
              </div>
              <form
                onSubmit={async (e) => {
                  enterFullscreen();
                  const ok = await handleAutoGenerateTest(e);
                  if (ok) {
                    setIsPracticeMode(false);
                    setPreExamStep('ready');
                  }
                }}
                className="id-modal-form"
              >
                <div className="id-form-group">
                  <label className="id-form-label">Test Title</label>
                  <input
                    type="text"
                    className="id-form-input"
                    placeholder="e.g., Practice Assessment (optional)"
                    value={newTestTitle}
                    onChange={(e) => setNewTestTitle(e.target.value)}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                  <div className="id-form-group">
                    <label className="id-form-label">Duration (mins)</label>
                    <div style={{ display: 'flex', gap: '6px', marginBottom: '6px', flexWrap: 'wrap' }}>
                      {[30, 45, 60, 90].map((mins) => (
                        <button
                          key={mins}
                          type="button"
                          onClick={() => setNewTestDuration(mins)}
                          style={{
                            padding: '4px 10px',
                            borderRadius: '999px',
                            fontSize: '0.78rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                            border: Number(newTestDuration) === mins ? '1px solid #4f46e5' : '1px solid #cbd5e1',
                            background: Number(newTestDuration) === mins ? '#eef2ff' : '#f8fafc',
                            color: Number(newTestDuration) === mins ? '#4338ca' : '#475569'
                          }}
                        >
                          {mins}m
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      className="id-form-input"
                      value={newTestDuration}
                      onChange={(e) => setNewTestDuration(e.target.value)}
                      min={10}
                      max={180}
                    />
                  </div>

                  <div className="id-form-group">
                    <label className="id-form-label">Questions</label>
                    <div style={{ display: 'flex', gap: '6px', marginBottom: '6px', flexWrap: 'wrap' }}>
                      {[2, 3, 5, 8].map((cnt) => (
                        <button
                          key={cnt}
                          type="button"
                          onClick={() => setAutoGenNumQuestions(cnt)}
                          style={{
                            padding: '4px 10px',
                            borderRadius: '999px',
                            fontSize: '0.78rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                            border: Number(autoGenNumQuestions) === cnt ? '1px solid #4f46e5' : '1px solid #cbd5e1',
                            background: Number(autoGenNumQuestions) === cnt ? '#eef2ff' : '#f8fafc',
                            color: Number(autoGenNumQuestions) === cnt ? '#4338ca' : '#475569'
                          }}
                        >
                          {cnt} Qs
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      className="id-form-input"
                      value={autoGenNumQuestions}
                      onChange={(e) => setAutoGenNumQuestions(Math.max(1, Math.min(20, parseInt(e.target.value, 10) || 1)))}
                      min={1}
                      max={20}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                  <div className="id-form-group">
                    <label className="id-form-label">Topic</label>
                    <select
                      className="id-form-select"
                      value={autoGenTopic}
                      onChange={(e) => setAutoGenTopic(e.target.value)}
                    >
                      <option value="All">All Topics</option>
                      <option value="Arrays">Arrays</option>
                      <option value="Dynamic Programming">Dynamic Programming</option>
                      <option value="Graphs">Graphs</option>
                      <option value="Trees">Trees</option>
                      <option value="Strings">Strings</option>
                      <option value="Linked Lists">Linked Lists</option>
                      <option value="Searching">Searching</option>
                      <option value="Recursion">Recursion</option>
                      <option value="General">General</option>
                    </select>
                  </div>

                  <div className="id-form-group">
                    <label className="id-form-label">Difficulty</label>
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      {[
                        { val: 'All', label: 'Balanced' },
                        { val: 'Easy', label: 'Easy' },
                        { val: 'Medium', label: 'Medium' },
                        { val: 'Hard', label: 'Hard' }
                      ].map((opt) => (
                        <button
                          key={opt.val}
                          type="button"
                          onClick={() => setAutoGenDifficulty(opt.val)}
                          style={{
                            padding: '7px 11px',
                            borderRadius: '8px',
                            fontSize: '0.8rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                            border: autoGenDifficulty === opt.val ? '1px solid #4f46e5' : '1px solid #cbd5e1',
                            background: autoGenDifficulty === opt.val ? '#eef2ff' : '#f8fafc',
                            color: autoGenDifficulty === opt.val ? '#4338ca' : '#475569'
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                {autoGenError && (
                  <div style={{
                    background: '#fef2f2',
                    border: '1px solid #fecaca',
                    borderRadius: '8px',
                    padding: '0.65rem 0.9rem',
                    color: '#b91c1c',
                    fontSize: '0.83rem'
                  }}>
                    ⚠️ {autoGenError}
                  </div>
                )}
                <div className="id-modal-footer">
                  <button type="button" className="id-modal-cancel-btn" onClick={() => setIsStudentTestModalOpen(false)}>Cancel</button>
                  <button type="submit" className="id-modal-submit-btn" disabled={isCreatingTest}>
                    {isCreatingTest ? '⚡ Generating...' : '⚡ Generate & Start'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </>
    );
  }

  if (selectedRole === 'Student') {
    return (
      <div className="app-container student-page">
        {/* Top Navbar */}
        <header className="header">
          <div className="header-left">
            <span className="question-counter">
              Question {question.number} of {questionsList.length || 1} {selectedTest ? `| ${selectedTest.title}` : ''}
            </span>
            <div className="progress-bar">
              <div
                className="progress-bar-fill"
                style={{
                  width: `${Math.min(100, Math.max(15, ((question.number || 1) / (questionsList.length || 1)) * 80))}%`
                }}
              />
            </div>
            {!isPracticeMode ? (
              <>
                <div
                  className={`timer-badge ${timeLeft <= 300 ? 'timer-warning' : ''} ${timeLeft <= 60 ? 'timer-critical' : ''}`}
                  title="Remaining Time"
                >
                  <span className="timer-icon">⏱</span>
                  <span className="timer-text">{formatTime(timeLeft)}</span>
                </div>
                <div
                  className="header-solved-counter"
                  onClick={() => setShowEvaluationReport(true)}
                  style={{ cursor: 'pointer' }}
                  title="Click to view detailed Evaluation Report"
                >
                  <GreenOutlinedTick size={15} />
                  <span>{solvedQuestionIds.length}/{questionsList.length || 1} Solved</span>
                </div>
                <div className="proctor-shield-badge" title="Real-time AI Proctoring Active">
                  <span className="proctor-shield-icon">🛡️</span>
                  <span className="proctor-shield-text">Proctored</span>
                </div>
              </>
            ) : (
              <span className="proctor-shield-badge" style={{ background: '#dcfce7', color: '#166534', borderColor: '#bbf7d0' }}>
                💻 Practice Mode
              </span>
            )}
            <button
              className="student-test-btn"
              onClick={() => {
                setFilteredBankQuestions(allBankQuestions);
                setIsStudentTestModalOpen(true);
              }}
              title="Create new mock test from Question Bank"
            >
              ⚡ Auto-Generate Mock Test
            </button>
          </div>

          <div className="header-right">
            {studentName && (
              <span
                className="student-name-badge"
                style={{
                  fontSize: '0.82rem',
                  fontWeight: 600,
                  color: '#6d28d9',
                  background: '#ede9fe',
                  padding: '5px 12px',
                  borderRadius: '20px',
                  border: '1px solid #ddd6fe',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                👤 {studentName}
              </span>
            )}
            {isPracticeMode ? (
              <button
                className="finish-exam-btn"
                style={{ background: '#0f172a' }}
                onClick={() => {
                  exitFullscreen();
                  setIsPracticeMode(false);
                  setPreExamStep('hub');
                }}
              >
                ← Back to Tests & Practice
              </button>
            ) : (
              <>
                {!isFullscreen && !isExamFinished && (
                  <button
                    type="button"
                    className="student-test-btn"
                    onClick={enterFullscreen}
                    title="Enable Fullscreen Test View"
                  >
                    ⛶ Enter Fullscreen
                  </button>
                )}
                <button
                  className="finish-exam-btn"
                  onClick={handleFinishExamClick}
                >
                  Finish Exam
                </button>
              </>
            )}
            <button className="logout-btn" onClick={handleLogout}>
              Logout
            </button>
          </div>
        </header>

        {/* Main Layout - LeetCode Style Split Columns */}
        <main className="main-layout student-mode">
          {/* Left Column: Problem Description Window */}
          <section className="problem-description-panel">
            {/* Problem Scroll Content */}
            <div className="problem-content-scroll">
              {selectedTest && (
                <div className="assigned-test-badge">
                  <span>Assigned Test: <strong>{selectedTest.title}</strong></span>
                  <span>⏱ {selectedTest.duration_minutes || 45} mins | 📊 {selectedTest.total_marks || 100} marks</span>
                </div>
              )}

              {questionsList.length > 1 && (
                <div className="question-select-wrapper">
                  <label htmlFor="question-select">Select Question:</label>
                  <select
                    id="question-select"
                    value={selectedQuestionId}
                    onChange={handleQuestionSelectChange}
                    className="language-dropdown"
                  >
                    {questionsList.map((q, idx) => {
                      const isSolved = solvedQuestionIds.includes(q.id);
                      return (
                        <option key={q.id} value={q.id}>
                          {isSolved ? '✓ ' : ''}Q{idx + 1}: {q.title} ({q.difficulty || 'Medium'}){isSolved ? ' — [Solved]' : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

              <div className="problem-title-section">
                <div className="problem-title-row">
                  <h2>{question.number}. {question.title}</h2>
                  {solvedQuestionIds.includes(selectedQuestionId) && (
                    <span className="problem-header-solved-tag" title="Question solved successfully!">
                      <GreenOutlinedTick size={18} showText={true} />
                    </span>
                  )}
                </div>
              </div>

              <div className="problem-text">
                <p>{question.description}</p>
              </div>

              {question.inputFormat && (
                <div className="format-section">
                  <h4>Input Format</h4>
                  <p>{question.inputFormat}</p>
                </div>
              )}

              {question.outputFormat && (
                <div className="format-section">
                  <h4>Output Format</h4>
                  <p>{question.outputFormat}</p>
                </div>
              )}

              <div className="examples-section">
                <h4>Example 1:</h4>
                <div className="example-card">
                  <div className="example-row">
                    <strong>Input:</strong> <code>{question.sampleInput || 'N/A'}</code>
                  </div>
                  <div className="example-row">
                    <strong>Output:</strong> <code>{question.sampleOutput || 'N/A'}</code>
                  </div>
                </div>
              </div>

              {question.constraints && (
                <div className="constraints-section">
                  <h4>Constraints:</h4>
                  <ul className="constraints-list">
                    {question.constraints.split('\n').filter(line => line.trim().length > 0).map((line, idx) => {
                      const cleanLine = line.trim().replace(/^[•\-\*]\s*/, '');
                      return (
                        <li key={idx}>
                          <code>{cleanLine}</code>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          </section>

          {/* Right Column: Code Editor & Output Window */}
          <section className="editor-and-output-panel">
            {/* Upper Section: Code Editor */}
            <div className="leetcode-editor-container">
              <div className="editor-top-bar">
                <div className="editor-left-tools">
                  <span className="code-symbol">{"</> Code"}</span>
                  <select
                    id="language-select"
                    className="language-dropdown leetcode-lang-select"
                    value={language}
                    onChange={handleLanguageChange}
                  >
                    <option value="Python 3">Python3</option>
                    <option value="C++">C++</option>
                    <option value="Java">Java</option>
                    <option value="JavaScript">JavaScript</option>
                    <option value="C">C</option>
                    <option value="Shell(.sh)">Shell (.sh)</option>
                    <option value="SQL">SQL</option>
                  </select>
                </div>
              </div>

              <div className="monaco-wrapper">
                <Editor
                  height="100%"
                  theme="vs-dark"
                  language={monacoLanguageMap(language)}
                  value={code}
                  onChange={(val) => setCode(val || '')}
                  options={{
                    fontSize: 14,
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    automaticLayout: true,
                    tabSize: 4,
                  }}
                />
              </div>

              <div className="editor-status-bar">
                <span className="status-saved">Saved</span>
                <span className="cursor-pos">Ln 1, Col 1</span>
              </div>
            </div>

            {/* Collapsible Output Window - Output windows appear ONLY when pressed on the buttons */}
            {showOutputWindow && (
              <div className="leetcode-output-window">
                <div className="output-header-tabs">
                  <div className="output-tab-buttons">
                    <button
                      className={`output-tab ${activeTab === 'input' ? 'active' : ''}`}
                      onClick={() => setActiveTab('input')}
                    >
                      ☑ Sample Testcase
                    </button>
                    <button
                      className={`output-tab ${activeTab === 'tests' ? 'active' : ''}`}
                      onClick={() => setActiveTab('tests')}
                    >
                      ❯_ Test Result {feedback.show ? `(${feedback.status})` : ''}
                    </button>
                  </div>
                  <button className="close-output-btn" onClick={() => setShowOutputWindow(false)} title="Close Output">
                    ✕
                  </button>
                </div>

                <div ref={tabContentRef} className="output-tab-body">
                  {activeTab === 'input' && (
                    <div className="output-custom-io">
                      <div className="io-field">
                        <div className="io-header-row">
                          <label>Sample Input:</label>
                          <span style={{ fontSize: '0.75rem', color: '#64748b' }}>Read-only (Sample Testcase)</span>
                        </div>
                        <textarea
                          className="io-textarea"
                          value={question.sampleInput || stdin || ''}
                          readOnly={true}
                          placeholder="No sample input required for this problem."
                          style={{
                            cursor: 'default',
                            backgroundColor: '#0a101f',
                            color: '#e2e8f0',
                            border: '1px solid #1e293b'
                          }}
                        />
                      </div>

                      <div ref={outputRef} className="io-field">
                        <label className="execution-output-header">Execution Output:</label>
                        {runError ? (
                          <div className="output-error-box">
                            <strong>Error:</strong> {runError}
                          </div>
                        ) : (
                          <pre className="execution-output-pre">
                            {runOutput || (isRunning ? 'Running code...' : 'Output will appear here.')}
                          </pre>
                        )}
                      </div>
                    </div>
                  )}

                  {activeTab === 'tests' && (
                    <div className="output-test-results">
                      {feedback.show ? (
                        <div>
                          <div className={`feedback-summary ${feedback.correct ? 'success' : 'failure'}`}>
                            <div className="feedback-status-row">
                              {feedback.correct && <GreenOutlinedTick size={20} showText={true} />}
                              <h4>Status: {feedback.status} | Score: {feedback.score}</h4>
                            </div>
                            <p>{feedback.message}</p>
                          </div>

                          {testCases.length > 0 && (
                            <div className="test-cases-list">
                              <h4>Test Cases Detail:</h4>
                              {testCases.map((tc, i) => (
                                <div key={i} className={`test-case-item ${tc.result === 'Accepted' ? 'pass' : 'fail'}`}>
                                  <span>
                                    <strong>Test Case #{tc.id || i + 1}:</strong> {tc.is_hidden ? '(Hidden)' : `Input: ${tc.input}`}
                                  </span>
                                  <span className="result-badge">{tc.result}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="no-submission-text">
                          {isSubmitting ? 'Evaluating test cases...' : 'You must run or submit your code first.'}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Bottom Controls Bar with Console, Run, and Submit buttons */}
            <div className="leetcode-action-bar">
              <button
                className="console-toggle-btn"
                onClick={() => setShowOutputWindow(prev => !prev)}
              >
                {showOutputWindow ? 'Console ˅' : 'Console ˄'}
              </button>

              <div className="action-buttons-group">
                <button
                  className={`run-btn ${isRunning ? 'running' : ''}`}
                  onClick={handleRun}
                  disabled={isRunning || isSubmitting}
                >
                  {isRunning ? 'Running...' : 'Run'}
                </button>
                <button
                  className="submit-btn"
                  onClick={handleSubmit}
                  disabled={isSubmitting || isRunning}
                >
                  {isSubmitting ? 'Submitting...' : 'Submit'}
                </button>
              </div>
            </div>
          </section>
        </main>

        {/* ── Auto-Generate Mock Test Modal ── */}
        {isStudentTestModalOpen && (
          <div className="id-modal-overlay" onClick={() => setIsStudentTestModalOpen(false)}>
            <div className="id-modal-card id-modal-card--wide" onClick={(e) => e.stopPropagation()}>
              <div className="id-modal-header">
                <div className="id-modal-title-group">
                  <div className="id-tmpl-icon">⚡</div>
                  <div>
                    <h3 className="id-modal-heading">Auto-Generate Mock Assessment</h3>
                    <p className="id-modal-subheading">Generate a new customized mock test from the Question Bank.</p>
                  </div>
                </div>
                <button className="id-modal-close" onClick={() => setIsStudentTestModalOpen(false)}>✕</button>
              </div>

              <form onSubmit={handleAutoGenerateTest} className="id-modal-form">
                {/* Row 1: Title + Duration + Marks */}
                <div className="id-form-row">
                  <div className="id-form-group flex-2">
                    <label className="id-form-label">Test Title</label>
                    <input
                      className="id-form-input"
                      type="text"
                      value={newTestTitle}
                      onChange={(e) => setNewTestTitle(e.target.value)}
                      placeholder={`e.g. Mock Test – ${new Date().toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })}`}
                    />
                  </div>
                  <div className="id-form-group">
                    <label className="id-form-label">Duration (min)</label>
                    <input
                      className="id-form-input"
                      type="number"
                      min="5"
                      max="180"
                      value={newTestDuration}
                      onChange={(e) => setNewTestDuration(e.target.value)}
                    />
                  </div>
                  <div className="id-form-group">
                    <label className="id-form-label">Total Marks</label>
                    <input
                      className="id-form-input"
                      type="number"
                      min="10"
                      value={newTestMarks}
                      onChange={(e) => setNewTestMarks(e.target.value)}
                    />
                  </div>
                </div>

                {/* Row 2: Questions + Topic + Difficulty */}
                <div className="id-form-row">
                  <div className="id-form-group">
                    <label className="id-form-label">No. of Questions (1–20)</label>
                    <input
                      className="id-form-input"
                      type="number"
                      min="1"
                      max="20"
                      value={autoGenNumQuestions}
                      onChange={(e) => setAutoGenNumQuestions(Math.min(20, Math.max(1, Number(e.target.value))))}
                    />
                  </div>
                  <div className="id-form-group flex-2">
                    <label className="id-form-label">Topic</label>
                    <select
                      className="id-form-select"
                      value={autoGenTopic}
                      onChange={(e) => setAutoGenTopic(e.target.value)}
                    >
                      <option value="All">All Topics</option>
                      <option value="Arrays">Arrays</option>
                      <option value="Dynamic Programming">Dynamic Programming</option>
                      <option value="Graphs">Graphs</option>
                      <option value="Trees">Trees</option>
                      <option value="Strings">Strings</option>
                      <option value="Linked Lists">Linked Lists</option>
                      <option value="Searching">Searching</option>
                      <option value="Recursion">Recursion</option>
                      <option value="General">General</option>
                    </select>
                  </div>
                  <div className="id-form-group flex-2">
                    <label className="id-form-label">Difficulty</label>
                    <select
                      className="id-form-select"
                      value={autoGenDifficulty}
                      onChange={(e) => setAutoGenDifficulty(e.target.value)}
                    >
                      <option value="All">Balanced (All)</option>
                      <option value="Easy">Easy Only</option>
                      <option value="Medium">Medium Only</option>
                      <option value="Hard">Hard Only</option>
                    </select>
                  </div>
                </div>

                {/* Strategy info callout */}
                <div style={{
                  background: 'linear-gradient(135deg, #1e3a5f 0%, #0f2445 100%)',
                  border: '1px solid #2563eb40',
                  borderRadius: '10px',
                  padding: '0.85rem 1.1rem',
                  marginBottom: '0.5rem',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '0.7rem'
                }}>
                  <span style={{ fontSize: '1.2rem', marginTop: '1px' }}>⚖️</span>
                  <div>
                    <div style={{ fontSize: '0.82rem', fontWeight: 600, color: '#93c5fd', marginBottom: '2px' }}>Balanced Selection Strategy</div>
                    <div style={{ fontSize: '0.78rem', color: '#94a3b8', lineHeight: 1.5 }}>
                      {autoGenDifficulty === 'All'
                        ? `Questions will be auto-picked as ~25% Easy, ~50% Medium, ~25% Hard from ${autoGenTopic === 'All' ? 'all topics' : autoGenTopic}. Order is randomised each time.`
                        : `All ${autoGenNumQuestions} question${autoGenNumQuestions !== 1 ? 's' : ''} will be picked randomly from ${autoGenDifficulty} difficulty${autoGenTopic !== 'All' ? ` in ${autoGenTopic}` : ''}.`
                      }
                    </div>
                  </div>
                </div>

                {/* Error message */}
                {autoGenError && (
                  <div style={{
                    background: '#3b0a0a',
                    border: '1px solid #dc2626',
                    borderRadius: '8px',
                    padding: '0.7rem 1rem',
                    color: '#fca5a5',
                    fontSize: '0.83rem',
                    marginBottom: '0.25rem'
                  }}>
                    ⚠️ {autoGenError}
                  </div>
                )}

                <div className="id-modal-footer">
                  <button type="button" className="id-modal-cancel-btn" onClick={() => setIsStudentTestModalOpen(false)}>
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="id-modal-submit-btn"
                    disabled={isCreatingTest}
                    style={isCreatingTest ? { opacity: 0.7, cursor: 'not-allowed' } : {}}
                  >
                    {isCreatingTest
                      ? '⚡ Generating...'
                      : `⚡ Generate & Start (${autoGenNumQuestions} Q${autoGenNumQuestions !== 1 ? 's' : ''})`
                    }
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* ── Finish Exam Confirmation Modal ── */}
        {showFinishConfirm && (
          <div className="finish-confirm-overlay" onClick={() => setShowFinishConfirm(false)}>
            <div className="finish-confirm-card" onClick={(e) => e.stopPropagation()}>
              <h3 className="finish-confirm-title">Finish Assessment</h3>
              <p className="finish-confirm-text">
                Are you sure you want to finish the exam? You have completed <strong>{solvedQuestionIds.length}</strong> of <strong>{questionsList.length || 1}</strong> questions.
              </p>
              <div className="finish-confirm-summary-box">
                <div className="finish-summary-item">
                  <span className="summary-label">Questions Solved</span>
                  <span className="summary-val solved-val">
                    <GreenOutlinedTick size={16} /> {solvedQuestionIds.length} / {questionsList.length || 1}
                  </span>
                </div>
                <div className="finish-summary-item">
                  <span className="summary-label">Time Remaining</span>
                  <span className="summary-val">{formatTime(timeLeft)}</span>
                </div>
              </div>
              <p className="finish-confirm-note">
                Submitting will finalize your assessment and generate your detailed performance evaluation report with questions solved, accuracy, time taken, and improvement suggestions.
              </p>
              <div className="finish-confirm-actions">
                <button
                  type="button"
                  className="finish-btn-secondary"
                  onClick={() => setShowFinishConfirm(false)}
                >
                  Keep Solving
                </button>
                <button
                  type="button"
                  className="finish-btn-primary"
                  onClick={handleConfirmFinishExam}
                >
                  Submit &amp; Finish Assessment
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Submission Success Notification Modal ── */}
        {showSubmissionNote && submissionNoteData && (
          <div className="finish-confirm-overlay">
            <div className="finish-confirm-card" style={{ maxWidth: 520, textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
              {/* Success Check Icon */}
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '1rem' }}>
                <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#16a34a" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" fill="rgba(34,197,94,0.10)" stroke="#16a34a" strokeWidth="1.8" />
                  <polyline points="8 12.5 11 15.5 16.5 9" stroke="#16a34a" strokeWidth="2.4" />
                </svg>
              </div>

              <h3 className="finish-confirm-title" style={{ color: '#16a34a', marginBottom: '0.5rem' }}>
                Test Submitted Successfully!
              </h3>
              <p className="finish-confirm-text" style={{ marginBottom: '1.25rem' }}>
                {submissionNoteData.noteText}
              </p>

              {/* Quick Stats — same summary box style */}
              <div className="finish-confirm-summary-box" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                <div className="finish-summary-item">
                  <span className="summary-label">Questions Solved</span>
                  <span className="summary-val solved-val">
                    <GreenOutlinedTick size={15} />
                    {submissionNoteData.solvedCount} / {submissionNoteData.totalQuestions}
                  </span>
                </div>
                <div className="finish-summary-item">
                  <span className="summary-label">Time Taken</span>
                  <span className="summary-val">
                    {String(Math.floor(submissionNoteData.timeTakenSeconds / 60)).padStart(2, '0')}:{String(submissionNoteData.timeTakenSeconds % 60).padStart(2, '0')}
                  </span>
                </div>
                <div className="finish-summary-item">
                  <span className="summary-label">Score</span>
                  <span className="summary-val">
                    {submissionNoteData.solvedCount * 10} / {submissionNoteData.totalQuestions * 10}
                  </span>
                </div>
              </div>

              <p className="finish-confirm-note">
                Your results have been securely recorded. View your full performance report or return to the main dashboard.
              </p>

              <div className="finish-confirm-actions">
                <button
                  type="button"
                  className="finish-btn-secondary"
                  onClick={handleDismissSubmissionNote}
                >
                  Back to Dashboard
                </button>
                <button
                  type="button"
                  className="finish-btn-primary"
                  onClick={handleViewReportFromNote}
                >
                  📊 View Detailed Report
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── Detailed Evaluation Report Modal ── */}
        <EvaluationReportModal
          isOpen={showEvaluationReport}
          onClose={() => {
            setShowEvaluationReport(false);
            // After viewing report, return to Student Hub if exam was finished
            if (isExamFinished) {
              setSolvedQuestionIds([]);
              setQuestionSubmissions({});
              setSubmissionNoteData(null);
              setIsExamFinished(false);
              setIsPracticeMode(false);
              setPreExamStep('hub');
            }
          }}
          testInfo={submissionNoteData?.testInfo || selectedTest}
          questions={submissionNoteData?.questions || questionsList}
          solvedQuestionIds={submissionNoteData?.solvedQuestionIds || solvedQuestionIds}
          questionSubmissions={submissionNoteData?.questionSubmissions || questionSubmissions}
          timeTakenSeconds={submissionNoteData?.timeTakenSeconds || calculateTimeTakenSeconds()}
          totalDurationMinutes={submissionNoteData?.totalDurationMinutes || selectedTest?.duration_minutes || 45}
          studentName={submissionNoteData?.studentName || studentName || user?.name || 'Student'}
          integrityReport={submissionNoteData?.integrityReport || null}
          violations={submissionNoteData?.violations || []}
          onRetakeOrNewTest={() => {
            setIsStudentTestModalOpen(true);
          }}
        />

        {/* ── Proctoring Agent Widget ── */}
        {!isExamFinished && !isPracticeMode && (
          <ProctoringWidget
            testId={selectedTestId || selectedTest?.id || 1}
            studentName={studentName || user?.name || 'Student'}
            studentEmail={user?.email || ''}
            onViolationOccurred={(data) => {
              console.log('[Proctoring] Violation:', data);
            }}
            onTerminateTest={handleProctoringTermination}
            isExamFinished={isExamFinished}
          />
        )}
      </div>
    );
  }

}

export default App
