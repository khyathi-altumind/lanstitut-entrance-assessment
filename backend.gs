/**
 * Lanstitut Entrance Assessment: Google Apps Script backend
 *
 * Everything lives in one Google Sheet:
 *   Config     settings (active question set, duration, schedule, ...)
 *   Questions  the question bank AND the answer key (never sent to students)
 *   Invites    who may take the test, with their access code
 *   Results    one row per attempt: Part A / Part B / total / percentage
 *   Responses  one row per answered question, with marks
 *
 * Part A (MCQ) is marked here against the answer key. Part B essays are stored with
 * Evaluation "pending" and blank Marks, for a separate marking process to fill in.
 *
 * Setup (details in README.md):
 *  1. Create a Google Sheet, open Extensions > Apps Script, paste this file as Code.gs.
 *  2. Project Settings > Script properties: ADMIN_KEY = a long random secret
 *     (protects the results endpoint).
 *  3. Reload the Sheet, then menu "Lanstitut Assessment" > "Set up sheets".
 *  4. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *     Paste the Web App URL into ENDPOINT_URL in index.html.
 */

// Leave as is when this script is bound to the Sheet (Extensions > Apps Script).
// Only needed for a standalone script project.
const SHEET_ID = "";

const TAB = {
  config: "Config",
  questions: "Questions",
  invites: "Invites",
  results: "Results",
  responses: "Responses"
};

const CONFIG_HEADERS = ["Key", "Value", "Notes"];
const QUESTION_HEADERS = ["Set", "Part", "Q No", "Type", "Question", "Instructions",
  "Option A", "Option B", "Option C", "Option D", "Answer", "Marks",
  "Min Words", "Max Words", "Rubric", "Active"];
const INVITE_HEADERS = ["Email", "Name", "Access Code", "Status", "Invited At", "Notes"];
const RESULT_HEADERS = ["Attempt ID", "Email", "Name", "Set", "Status", "Started At", "Submitted At",
  "Tab Switches", "End Reason", "Part A Score", "Part A Max", "Part B Score", "Part B Max",
  "Total", "Max", "Percentage", "Essay Marking", "Reviewed Total", "Reviewed By", "Remarks", "Last Updated"];
const RESPONSE_HEADERS = ["Timestamp", "Attempt ID", "Email", "Set", "Question ID", "Part", "Q No", "Type",
  "Selected", "Answer Text", "Words", "Correct?", "Marks", "Max Marks", "Evaluation", "Feedback",
  "Time Spent (sec)", "Auto-submitted", "Late"];

// Settings. Values in the Config tab override these; missing keys fall back to them.
const CONFIG_DEFAULTS = [
  ["ACTIVE_SET", "SET 2", "Question set students get. Must match the Set column in Questions."],
  ["TEST_TITLE", "Lanstitut Entrance Examination", "Shown to students and in invite emails."],
  ["DURATION_MINUTES", 90, "Total exam time. The clock runs on the server from the moment a student starts."],
  ["TEST_START", "", "Optional, e.g. 2026-12-10T10:00:00+05:30. Blank = students can start any time."],
  ["ENTRY_WINDOW_MINUTES", 15, "With TEST_START set: minutes after the start during which students can begin."],
  ["INVITE_ONLY", false, "TRUE = only emails in Invites, with the matching access code, can take the test. FALSE = anyone with the link enters email and name."],
  ["TAB_SWITCH_LIMIT", 2, "Warnings for leaving the exam tab. The next time submits the exam. 0 = submit the first time."],
  ["SHUFFLE_QUESTIONS", true, "Shuffle question order inside each part, per student."],
  ["LATE_GRACE_MINUTES", 2, "Answers that arrive this long after time is up still count (slow networks)."],
  ["ASSESSMENT_URL", "", "Public link of index.html. Used in invite emails."],
  ["SUPPORT_EMAIL", "admin@lanstitut.com", "Shown to students for help."]
];

// Added to Invites by "Set up sheets" so the exam can be tried straight away.
// Delete this row before inviting real students.
const TEST_INVITE = ["test.student@example.com", "Test Student", "LANS01", "", "", "Test invite: delete before going live"];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/* ============================================================
   WEB APP ENTRY POINTS
   ============================================================ */

function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    if (p.action === "config") return json_(handleConfig_());
    if (p.action === "check") return json_(handleCheck_(p));
    if (p.action === "start") return json_(handleStart_(p));
    if (p.action === "results") return json_(handleResults_(p));
    return ContentService.createTextOutput("Lanstitut assessment backend is live.");
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: "server_error", message: "Something went wrong. Please try again." });
  }
}

// The exam page posts with mode "no-cors" (no CORS preflight on Apps Script),
// so it cannot read these replies; they are for manual testing only.
function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.type === "answer") handleAnswer_(d);
    else if (d.type === "violation") handleViolation_(d);
    else if (d.type === "finish") handleFinish_(d);
    return json_({ ok: true });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: String(err) });
  }
}

/* ============================================================
   STUDENT ACTIONS
   ============================================================ */

/** Public settings for the landing page. No questions, no answers. */
function handleConfig_() {
  ensureSetup_();
  const cfg = getConfig_();
  const qs = getQuestions_(cfg.ACTIVE_SET);
  return Object.assign({
    ok: true,
    title: cfg.TEST_TITLE,
    set: cfg.ACTIVE_SET,
    durationMinutes: cfg.DURATION_MINUTES,
    inviteOnly: cfg.INVITE_ONLY,
    supportEmail: cfg.SUPPORT_EMAIL,
    tabSwitchLimit: cfg.TAB_SWITCH_LIMIT,
    partA: summarisePart_(qs, "A"),
    partB: summarisePart_(qs, "B")
  }, entryWindow_(cfg));
}

/** Checks email + code before the instructions screen. Creates nothing. */
function handleCheck_(p) {
  const cfg = getConfig_();
  const ss = ss_();
  const v = validateCandidate_(ss, cfg, p);
  if (!v.ok) return v;
  const existing = findAttempt_(ss, v.email, cfg.ACTIVE_SET);
  if (existing) {
    if (existing.status !== "in_progress") return alreadySubmitted_(cfg);
    if (remainingMs_(existing, cfg) <= 0) return timeOver_(cfg);
    return { ok: true, name: v.name, resume: true };
  }
  const win = entryWindow_(cfg);
  if (win.status !== "open") return windowError_(win, cfg);
  return { ok: true, name: v.name, resume: false };
}

/** Starts (or resumes) the attempt and returns the questions WITHOUT answers. */
function handleStart_(p) {
  const cfg = getConfig_();
  const ss = ss_();
  const v = validateCandidate_(ss, cfg, p);
  if (!v.ok) return v;

  const questions = getQuestions_(cfg.ACTIVE_SET);
  if (!questions.length) {
    return { ok: false, error: "no_questions", message: "The exam is not ready yet. Please contact " + cfg.SUPPORT_EMAIL + "." };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let attempt;
  try {
    attempt = findAttempt_(ss, v.email, cfg.ACTIVE_SET);
    if (attempt) {
      if (attempt.status !== "in_progress") return alreadySubmitted_(cfg);
      if (remainingMs_(attempt, cfg) <= 0) {
        closeAttempt_(ss, attempt, "auto_submitted", "time_limit");
        return timeOver_(cfg);
      }
    } else {
      const win = entryWindow_(cfg);
      if (win.status !== "open") return windowError_(win, cfg);
      attempt = createAttempt_(ss, v.email, v.name, cfg.ACTIVE_SET);
      setInviteStatus_(ss, v.email, "started");
    }
  } finally {
    lock.releaseLock();
  }

  return {
    ok: true,
    attemptId: attempt.id,
    name: attempt.name,
    title: cfg.TEST_TITLE,
    set: cfg.ACTIVE_SET,
    durationSec: cfg.DURATION_MINUTES * 60,
    startedAt: attempt.startedAt,
    serverNow: Date.now(),
    tabSwitches: attempt.tabSwitches,
    tabSwitchLimit: cfg.TAB_SWITCH_LIMIT,
    shuffle: cfg.SHUFFLE_QUESTIONS,
    supportEmail: cfg.SUPPORT_EMAIL,
    answered: answeredIds_(ss, attempt.id),
    questions: questions.map(publicQuestion_)
  };
}

/** One answer. MCQs are marked here against the answer key; essays are stored for marking later. */
function handleAnswer_(d) {
  const cfg = getConfig_();
  const ss = ss_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const attempt = findAttemptById_(ss, d.attemptId);
    if (!attempt) return;
    const q = getQuestions_(attempt.set).find(x => x.id === d.questionId);
    if (!q) return;
    if (answeredIds_(ss, attempt.id).indexOf(q.id) !== -1) return; // first submission wins

    const graceMs = cfg.LATE_GRACE_MINUTES * 60000;
    const late = Date.now() > attempt.startedAt + cfg.DURATION_MINUTES * 60000 + graceMs;

    let selected = "", text = "", words = "", correct = "", marks = 0, evaluation;
    if (q.type === "mcq") {
      selected = String(d.selected || "").trim().toUpperCase().slice(0, 1);
      const isCorrect = selected !== "" && selected === q.answer;
      correct = selected === "" ? "" : (isCorrect ? "Yes" : "No");
      marks = isCorrect && !late ? q.marks : 0;
      evaluation = selected === "" ? "no_answer" : "auto";
    } else {
      text = String(d.text || "").slice(0, 20000);
      words = countWords_(text);
      if (!words) evaluation = "no_answer";
      else if (late) evaluation = "late";
      else evaluation = "pending";
    }
    if (late) evaluation = "late";

    sheet_(ss, TAB.responses, RESPONSE_HEADERS).appendRow([
      new Date(), attempt.id, attempt.email, attempt.set, q.id, q.part, q.qNo, q.type,
      selected, text, words, correct, q.type === "mcq" ? marks : (evaluation === "pending" ? "" : 0),
      q.marks, evaluation, "", Math.max(0, Math.round(Number(d.timeSpentSec) || 0)),
      d.auto ? "Yes" : "No", late ? "Yes" : "No"
    ]);
    rememberAnswered_(attempt.id, q.id);

    // An answer can arrive after "finish" (the page sends them together when time runs out).
    if (attempt.status !== "in_progress") recomputeAttempt_(ss, attempt.id);
  } finally {
    lock.releaseLock();
  }
}

function handleViolation_(d) {
  const ss = ss_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const attempt = findAttemptById_(ss, d.attemptId);
    if (!attempt || attempt.status !== "in_progress") return;
    const sh = sheet_(ss, TAB.results, RESULT_HEADERS);
    sh.getRange(attempt.row, col_(RESULT_HEADERS, "Tab Switches")).setValue(attempt.tabSwitches + 1);
  } finally {
    lock.releaseLock();
  }
}

function handleFinish_(d) {
  const ss = ss_();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const attempt = findAttemptById_(ss, d.attemptId);
    if (!attempt || attempt.status !== "in_progress") return;
    const reason = ["completed", "time_limit", "tab_switch_limit"].indexOf(d.reason) !== -1 ? d.reason : "completed";
    closeAttempt_(ss, attempt, reason === "completed" ? "submitted" : "auto_submitted", reason);
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================
   ADMIN / INTEGRATION ENDPOINT
   GET ?action=results&key=ADMIN_KEY[&email=...]
   For the onboarding portal later: score and percentage per student.
   ============================================================ */

function handleResults_(p) {
  const adminKey = prop_("ADMIN_KEY");
  if (!adminKey || p.key !== adminKey) return { ok: false, error: "invalid_key" };
  const ss = ss_();
  const values = sheet_(ss, TAB.results, RESULT_HEADERS).getDataRange().getValues();
  const email = p.email ? normEmail_(p.email) : null;
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const r = rowObject_(RESULT_HEADERS, values[i]);
    if (!r["Attempt ID"]) continue;
    if (email && normEmail_(r["Email"]) !== email) continue;
    out.push({
      email: r["Email"], name: r["Name"], set: r["Set"], status: r["Status"],
      startedAt: iso_(r["Started At"]), submittedAt: iso_(r["Submitted At"]),
      partA: num_(r["Part A Score"]), partAMax: num_(r["Part A Max"]),
      partB: num_(r["Part B Score"]), partBMax: num_(r["Part B Max"]),
      total: num_(r["Total"]), reviewedTotal: num_(r["Reviewed Total"]), max: num_(r["Max"]),
      percentage: num_(r["Percentage"]), essayMarking: r["Essay Marking"], tabSwitches: num_(r["Tab Switches"])
    });
  }
  return { ok: true, results: out };
}

/* ============================================================
   SCORING
   ============================================================ */

/** Recalculates one attempt's scores from Responses. Caller holds the script lock. */
function recomputeAttempt_(ss, attemptId) {
  const attempt = findAttemptById_(ss, attemptId);
  if (!attempt) return;
  const questions = getQuestions_(attempt.set);
  const maxA = sumMarks_(questions.filter(q => q.part === "A"));
  const maxB = sumMarks_(questions.filter(q => q.part === "B"));

  const values = sheet_(ss, TAB.responses, RESPONSE_HEADERS).getDataRange().getValues();
  const C = idx_(RESPONSE_HEADERS);
  const seen = {};
  let a = 0, b = 0, pending = 0;
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (r[C["Attempt ID"]] !== attemptId || seen[r[C["Question ID"]]]) continue;
    seen[r[C["Question ID"]]] = true;
    const m = Number(r[C["Marks"]]) || 0;
    if (r[C["Part"]] === "A") a += m; else b += m;
    // An essay counts as marked once its Marks cell is filled in.
    if (r[C["Type"]] === "essay" && r[C["Marks"]] === "") pending++;
  }

  const markingStatus = pending ? "to mark (" + pending + ")" : "done";

  const total = a + b, max = maxA + maxB;
  const sh = sheet_(ss, TAB.results, RESULT_HEADERS);
  const reviewed = sh.getRange(attempt.row, col_(RESULT_HEADERS, "Reviewed Total")).getValue();
  const finalTotal = reviewed === "" || reviewed === null ? total : Number(reviewed);
  const pct = max ? Math.round((finalTotal / max) * 1000) / 10 : 0;

  sh.getRange(attempt.row, col_(RESULT_HEADERS, "Part A Score"), 1, 8)
    .setValues([[a, maxA, b, maxB, total, max, pct, markingStatus]]);
  sh.getRange(attempt.row, col_(RESULT_HEADERS, "Last Updated")).setValue(new Date());
}

function closeAttempt_(ss, attempt, status, reason) {
  const sh = sheet_(ss, TAB.results, RESULT_HEADERS);
  sh.getRange(attempt.row, col_(RESULT_HEADERS, "Status")).setValue(status);
  sh.getRange(attempt.row, col_(RESULT_HEADERS, "Submitted At")).setValue(new Date());
  sh.getRange(attempt.row, col_(RESULT_HEADERS, "End Reason")).setValue(reason);
  setInviteStatus_(ss, attempt.email, "completed");
  recomputeAttempt_(ss, attempt.id);
}

/* ============================================================
   SHEET MENU (admin tools)
   ============================================================ */

function onOpen() {
  SpreadsheetApp.getUi().createMenu("Lanstitut Assessment")
    .addItem("Set up sheets (adds sample SET 2)", "setupSheets")
    .addItem("Send pending invites", "sendInvites")
    .addSeparator()
    .addItem("Recalculate all results (after marking essays)", "recalculateAllResults")
    .addItem("Apply Config / Questions changes now", "clearCaches")
    .addToUi();
}

function setupSheets() {
  setupSheets_();
  toast_("Sheets are ready. Test login: test.student@example.com / LANS01.");
}

/** Creates any missing tabs and loads the sample SET 2 if it isn't there. Safe to run again. */
function setupSheets_() {
  const ss = ss_();
  const cfgSheet = sheet_(ss, TAB.config, CONFIG_HEADERS);
  const existingKeys = cfgSheet.getDataRange().getValues().slice(1).map(r => r[0]);
  CONFIG_DEFAULTS.forEach(row => { if (existingKeys.indexOf(row[0]) === -1) cfgSheet.appendRow(row); });

  const qSheet = sheet_(ss, TAB.questions, QUESTION_HEADERS);
  const hasSet2 = qSheet.getDataRange().getValues().slice(1).some(r => String(r[0]).trim() === "SET 2");
  // SAMPLE_SET_2 lives in a separate, private script file (private/sample-set-2.gs),
  // so the answer key is not in the public repository.
  if (!hasSet2 && typeof SAMPLE_SET_2 === "function") {
    const rows = SAMPLE_SET_2();
    qSheet.getRange(qSheet.getLastRow() + 1, 1, rows.length, QUESTION_HEADERS.length).setValues(rows);
  }
  const invSheet = sheet_(ss, TAB.invites, INVITE_HEADERS);
  if (invSheet.getLastRow() < 2) invSheet.appendRow(TEST_INVITE);
  sheet_(ss, TAB.results, RESULT_HEADERS);
  sheet_(ss, TAB.responses, RESPONSE_HEADERS);

  [TAB.config, TAB.questions].forEach(n => ss.getSheetByName(n).getDataRange().setWrap(true).setVerticalAlignment("top"));
  clearCaches();
}

/** Runs the sheet setup once, if the Questions tab has no rows yet (first visit after deploying). */
function ensureSetup_() {
  const sh = ss_().getSheetByName(TAB.questions);
  if (sh && sh.getLastRow() > 1) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const again = ss_().getSheetByName(TAB.questions);
    if (!again || again.getLastRow() <= 1) setupSheets_();
  } finally {
    lock.releaseLock();
  }
}

/** Emails every Invites row whose Status is blank, "pending" or "resend". */
function sendInvites() {
  const cfg = getConfig_();
  if (!cfg.ASSESSMENT_URL) { toast_("Set ASSESSMENT_URL in the Config tab first."); return; }
  const ss = ss_();
  const sh = sheet_(ss, TAB.invites, INVITE_HEADERS);
  const values = sh.getDataRange().getValues();
  const C = idx_(INVITE_HEADERS);
  const win = entryWindow_(cfg);
  let sent = 0, skipped = 0;

  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const status = String(row[C["Status"]] || "").trim().toLowerCase();
    if (["", "pending", "resend"].indexOf(status) === -1) continue;
    const email = normEmail_(row[C["Email"]]);
    if (!EMAIL_RE.test(email)) { sh.getRange(i + 1, C["Notes"] + 1).setValue("Invalid email"); skipped++; continue; }
    if (MailApp.getRemainingDailyQuota() < 1) { toast_("Daily email quota reached. " + sent + " sent; run again tomorrow."); break; }

    const code = String(row[C["Access Code"]] || "").trim() || makeCode_();
    const name = String(row[C["Name"]] || "").trim();
    const link = cfg.ASSESSMENT_URL + (cfg.ASSESSMENT_URL.indexOf("?") === -1 ? "?" : "&") +
      "email=" + encodeURIComponent(email) + "&code=" + encodeURIComponent(code);
    const when = win.opensAt
      ? "The exam opens on " + formatIST_(win.opensAt) + ". You can start until " + formatIST_(win.closesAt) + ".\n"
      : "You can take the exam at any time.\n";

    MailApp.sendEmail({
      to: email,
      name: "Lanstitut",
      replyTo: cfg.SUPPORT_EMAIL || undefined,
      subject: cfg.TEST_TITLE + ": your invitation",
      body:
        "Dear " + (name || "candidate") + ",\n\n" +
        "You are invited to take the " + cfg.TEST_TITLE + ".\n\n" +
        "Link: " + link + "\n" +
        "Email: " + email + "\n" +
        "Access code: " + code + "\n\n" +
        when +
        "The exam takes " + cfg.DURATION_MINUTES + " minutes and can be taken only once. Use a laptop or desktop " +
        "with a stable internet connection, and stay on the exam tab until you submit.\n\n" +
        "Questions? Write to " + cfg.SUPPORT_EMAIL + ".\n\nLanstitut"
    });
    sh.getRange(i + 1, C["Access Code"] + 1).setValue(code);
    sh.getRange(i + 1, C["Status"] + 1).setValue("sent");
    sh.getRange(i + 1, C["Invited At"] + 1).setValue(new Date());
    sent++;
  }
  toast_(sent + " invite(s) sent" + (skipped ? ", " + skipped + " skipped (see Notes)" : "") + ".");
}

function recalculateAllResults() {
  const ss = ss_();
  clearCaches();
  const values = sheet_(ss, TAB.results, RESULT_HEADERS).getDataRange().getValues();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    for (let i = 1; i < values.length; i++) if (values[i][0]) recomputeAttempt_(ss, values[i][0]);
  } finally { lock.releaseLock(); }
  toast_("Results recalculated.");
}

function clearCaches() {
  const c = CacheService.getScriptCache();
  c.remove("config");
  const sets = sheet_(ss_(), TAB.questions, QUESTION_HEADERS).getDataRange().getValues().slice(1).map(r => String(r[0]).trim());
  c.removeAll(sets.filter((s, i) => s && sets.indexOf(s) === i).map(s => "q_" + s));
}

/* ============================================================
   DATA HELPERS
   ============================================================ */

function getConfig_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get("config");
  if (hit) return JSON.parse(hit);

  const cfg = {};
  CONFIG_DEFAULTS.forEach(r => { cfg[r[0]] = r[1]; });
  const sh = ss_().getSheetByName(TAB.config);
  if (sh) {
    sh.getDataRange().getValues().slice(1).forEach(r => {
      const k = String(r[0] || "").trim();
      if (!k || !(k in cfg) || r[1] === "" && typeof cfg[k] !== "string") return;
      cfg[k] = r[1] instanceof Date ? r[1].toISOString() : r[1];
    });
  }
  ["DURATION_MINUTES", "ENTRY_WINDOW_MINUTES", "TAB_SWITCH_LIMIT", "LATE_GRACE_MINUTES"].forEach(k => { cfg[k] = Number(cfg[k]) || 0; });
  if (cfg.DURATION_MINUTES <= 0) cfg.DURATION_MINUTES = 90;
  ["INVITE_ONLY", "SHUFFLE_QUESTIONS"].forEach(k => { cfg[k] = bool_(cfg[k]); });
  ["ACTIVE_SET", "TEST_TITLE", "TEST_START", "ASSESSMENT_URL", "SUPPORT_EMAIL"].forEach(k => { cfg[k] = String(cfg[k] || "").trim(); });

  cache.put("config", JSON.stringify(cfg), 60);
  return cfg;
}

/** The full question set including answers and rubrics. Server side only. */
function getQuestions_(setName) {
  const cache = CacheService.getScriptCache();
  const key = "q_" + setName;
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);

  const sh = ss_().getSheetByName(TAB.questions);
  if (!sh) return [];
  const C = idx_(QUESTION_HEADERS);
  const out = [];
  sh.getDataRange().getValues().slice(1).forEach(r => {
    if (String(r[C["Set"]]).trim() !== setName) return;
    if (r[C["Active"]] !== "" && !bool_(r[C["Active"]])) return;
    const part = String(r[C["Part"]]).trim().toUpperCase();
    const qNo = Number(r[C["Q No"]]);
    const prompt = String(r[C["Question"]] || "").trim();
    if (!part || !qNo || !prompt) return;
    const type = String(r[C["Type"]]).trim().toLowerCase() === "essay" ? "essay" : "mcq";
    const options = ["Option A", "Option B", "Option C", "Option D"]
      .map((h, i) => ({ key: "ABCD"[i], text: String(r[C[h]] === "" ? "" : r[C[h]]).trim() }))
      .filter(o => o.text);
    out.push({
      id: part + qNo, part: part, qNo: qNo, type: type, prompt: prompt,
      instructions: String(r[C["Instructions"]] || "").trim(),
      options: type === "mcq" ? options : [],
      answer: String(r[C["Answer"]] || "").trim().toUpperCase().slice(0, 1),
      marks: Number(r[C["Marks"]]) || (type === "essay" ? 15 : 1),
      minWords: Number(r[C["Min Words"]]) || 0,
      maxWords: Number(r[C["Max Words"]]) || 0,
      rubric: String(r[C["Rubric"]] || "").trim()
    });
  });
  out.sort((x, y) => x.part === y.part ? x.qNo - y.qNo : (x.part < y.part ? -1 : 1));
  // An empty set is not cached, so questions added to the Sheet show up straight away.
  if (out.length) cache.put(key, JSON.stringify(out), 600);
  return out;
}

function publicQuestion_(q) {
  return { id: q.id, part: q.part, qNo: q.qNo, type: q.type, prompt: q.prompt, instructions: q.instructions,
    options: q.options, marks: q.marks, minWords: q.minWords, maxWords: q.maxWords };
}

function summarisePart_(qs, part) {
  const list = qs.filter(q => q.part === part);
  return { count: list.length, marks: sumMarks_(list) };
}

function validateCandidate_(ss, cfg, p) {
  const email = normEmail_(p.email);
  if (!EMAIL_RE.test(email)) return { ok: false, error: "invalid_email", message: "Enter a valid email address." };
  if (!cfg.INVITE_ONLY) {
    const name = String(p.name || "").trim().slice(0, 120);
    if (!name) return { ok: false, error: "name_required", message: "Enter your full name." };
    return { ok: true, email: email, name: name };
  }
  const code = String(p.code || "").trim().toUpperCase();
  const inv = findInvite_(ss, email);
  if (!inv || !code || String(inv.code).trim().toUpperCase() !== code) {
    return { ok: false, error: "not_invited", message: "This email and access code don't match an invitation. Check the invite email, or contact " + cfg.SUPPORT_EMAIL + "." };
  }
  return { ok: true, email: email, name: inv.name };
}

function findInvite_(ss, email) {
  const values = sheet_(ss, TAB.invites, INVITE_HEADERS).getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (normEmail_(values[i][0]) === email) return { row: i + 1, email: email, name: String(values[i][1] || "").trim(), code: values[i][2] };
  }
  return null;
}

function setInviteStatus_(ss, email, status) {
  const inv = findInvite_(ss, email);
  if (inv) sheet_(ss, TAB.invites, INVITE_HEADERS).getRange(inv.row, col_(INVITE_HEADERS, "Status")).setValue(status);
}

function createAttempt_(ss, email, name, set) {
  const id = Utilities.getUuid();
  const now = new Date();
  const sh = sheet_(ss, TAB.results, RESULT_HEADERS);
  const row = new Array(RESULT_HEADERS.length).fill("");
  const C = idx_(RESULT_HEADERS);
  row[C["Attempt ID"]] = id; row[C["Email"]] = email; row[C["Name"]] = name; row[C["Set"]] = set;
  row[C["Status"]] = "in_progress"; row[C["Started At"]] = now; row[C["Tab Switches"]] = 0;
  row[C["Essay Marking"]] = "not submitted"; row[C["Last Updated"]] = now;
  sh.appendRow(row);
  return { row: sh.getLastRow(), id: id, email: email, name: name, set: set, status: "in_progress", startedAt: now.getTime(), tabSwitches: 0 };
}

function findAttempt_(ss, email, set) {
  return scanAttempts_(ss, r => normEmail_(r[1]) === email && String(r[3]) === set);
}

function findAttemptById_(ss, id) {
  if (!id) return null;
  return scanAttempts_(ss, r => r[0] === id);
}

function scanAttempts_(ss, match) {
  const values = sheet_(ss, TAB.results, RESULT_HEADERS).getDataRange().getValues();
  const C = idx_(RESULT_HEADERS);
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (!r[0] || !match(r)) continue;
    return {
      row: i + 1, id: r[C["Attempt ID"]], email: normEmail_(r[C["Email"]]), name: r[C["Name"]], set: String(r[C["Set"]]),
      status: r[C["Status"]], startedAt: new Date(r[C["Started At"]]).getTime(), tabSwitches: Number(r[C["Tab Switches"]]) || 0
    };
  }
  return null;
}

function answeredIds_(ss, attemptId) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get("ans_" + attemptId);
  if (hit) return JSON.parse(hit);
  const values = sheet_(ss, TAB.responses, RESPONSE_HEADERS).getDataRange().getValues();
  const C = idx_(RESPONSE_HEADERS);
  const ids = [];
  for (let i = 1; i < values.length; i++) if (values[i][C["Attempt ID"]] === attemptId) ids.push(values[i][C["Question ID"]]);
  cache.put("ans_" + attemptId, JSON.stringify(ids), 21600);
  return ids;
}

function rememberAnswered_(attemptId, qid) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get("ans_" + attemptId);
  const ids = hit ? JSON.parse(hit) : null;
  if (!ids) return; // next read rebuilds it from the sheet
  ids.push(qid);
  cache.put("ans_" + attemptId, JSON.stringify(ids), 21600);
}

function remainingMs_(attempt, cfg) {
  return attempt.startedAt + cfg.DURATION_MINUTES * 60000 - Date.now();
}

/** "not_open" | "open" | "closed", per the server clock. */
function entryWindow_(cfg) {
  if (!cfg.TEST_START) return { status: "open" };
  const opensAt = new Date(cfg.TEST_START).getTime();
  if (isNaN(opensAt)) return { status: "open" };
  const closesAt = opensAt + (cfg.ENTRY_WINDOW_MINUTES || 15) * 60000;
  const now = Date.now();
  return { status: now < opensAt ? "not_open" : (now < closesAt ? "open" : "closed"), opensAt: opensAt, closesAt: closesAt, serverNow: now };
}

function windowError_(win, cfg) {
  if (win.status === "not_open") return Object.assign({ ok: false, error: "not_open", message: "The exam opens at " + formatIST_(win.opensAt) + "." }, win);
  return Object.assign({ ok: false, error: "closed", message: "The time to start this exam has passed. Contact " + cfg.SUPPORT_EMAIL + " if you think this is a mistake." }, win);
}

function alreadySubmitted_(cfg) {
  return { ok: false, error: "already_submitted", message: "You have already submitted this exam. Each candidate can take it once. Questions? Contact " + cfg.SUPPORT_EMAIL + "." };
}

function timeOver_(cfg) {
  return { ok: false, error: "time_over", message: "Your exam time is over and your answers have been submitted. Questions? Contact " + cfg.SUPPORT_EMAIL + "." };
}

/* ---------- small utilities ---------- */

function ss_() { return SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet(); }

function sheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(headers);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#E9F3D0");
  }
  return sh;
}

function idx_(headers) { const m = {}; headers.forEach((h, i) => { m[h] = i; }); return m; }
function col_(headers, name) { return headers.indexOf(name) + 1; }
function rowObject_(headers, row) { const o = {}; headers.forEach((h, i) => { o[h] = row[i]; }); return o; }
function sumMarks_(qs) { return qs.reduce((s, q) => s + q.marks, 0); }
function normEmail_(e) { return String(e || "").trim().toLowerCase(); }
function bool_(v) { return v === true || /^(true|yes|1|y)$/i.test(String(v).trim()); }
function num_(v) { return v === "" || v === null || isNaN(Number(v)) ? null : Number(v); }
function iso_(v) { return v instanceof Date ? v.toISOString() : (v || null); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function countWords_(t) { const m = String(t || "").trim().match(/\S+/g); return m ? m.length : 0; }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function makeCode_() {
  let s = "";
  for (let i = 0; i < 6; i++) s += CODE_ALPHABET.charAt(Math.floor(Math.random() * CODE_ALPHABET.length));
  return s;
}

function formatIST_(ms) {
  return Utilities.formatDate(new Date(ms), "Asia/Kolkata", "d MMM yyyy, h:mm a") + " IST";
}

function toast_(msg) {
  try { SpreadsheetApp.getActiveSpreadsheet().toast(msg, "Lanstitut Assessment", 8); } catch (e) { console.log(msg); }
}

