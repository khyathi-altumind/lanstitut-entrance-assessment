# Lanstitut Entrance Assessment

A standalone online entrance exam, built like the Altumind internship assessment: one static page plus a Google Apps Script backend. Everything is stored in a Google Sheet.

- **Part A:** multiple-choice questions, marked automatically against the answer key.
- **Part B:** essays, stored for marking. Marking happens elsewhere: fill in the **Marks** column and the totals update.
- **Results:** score and percentage per student, in the Sheet and through a small JSON endpoint. The onboarding portal can read them later.

## Files

| File | What it is |
|---|---|
| `index.html` | The exam page for students. Host it as-is, for example on GitHub Pages. |
| `backend.gs` | The Apps Script backend. Paste it into the Sheet's Apps Script editor. |

The questions are **not** in `index.html`. They live in the Sheet's `Questions` tab, so you can change them without touching code. The answer key never leaves the server; answers are marked there.

## Setup

1. Go to sheets.google.com and create a blank Sheet, for example "Lanstitut Entrance Assessment".
2. **Extensions > Apps Script**:
   - Delete everything in `Code.gs`, paste in all of `backend.gs`, and press **Save** (Ctrl+S).
   - To load the sample SET 2: click **+ > Script**, name it `sample-set-2`, paste in `private/sample-set-2.gs`, and save.
     - That file holds the answer key, so it is **not** in this repository. Ask the team for it.
     - Without it, **Set up sheets** creates an empty `Questions` tab for you to fill in.
3. Still in Apps Script: **Project Settings** (gear icon) > **Script properties** > **Add script property**:
   - Property `ADMIN_KEY`, value: a long random secret. It protects the results endpoint.
   - Then **Save script properties**.
4. Go back to the Sheet tab and reload the page. A **Lanstitut Assessment** menu appears after a few seconds.
5. Menu > **Set up sheets (adds sample SET 2)**.
   - Google asks for permission the first time. Choose your account, then **Advanced > Go to (project name) > Allow**.
   - Run the menu item again after allowing.
   - This creates the tabs `Config`, `Questions`, `Invites`, `Results` and `Responses`. It loads SET 2 and adds one test invite.
6. In Apps Script: **Deploy > New deployment**:
   - Gear icon: choose **Web app**.
   - Execute as: **Me**.
   - Who has access: **Anyone**.
   - Press **Deploy** and copy the **Web app URL** (ends in `/exec`).
7. Open that URL in a browser. It should say *Lanstitut assessment backend is live.*
8. In `index.html`, replace `REPLACE_WITH_YOUR_APPS_SCRIPT_WEB_APP_URL` with the Web app URL.

After editing `backend.gs`, use **Deploy > Manage deployments > pencil icon > Version: New version > Deploy**. This keeps the same URL.

## Live test link

https://khyathi-altumind.github.io/lanstitut-entrance-assessment/

The page is hosted on GitHub Pages from this repository's `main` branch. Every push to `main` updates it within a minute or two.

## Access code

**Off by default** (`Config > INVITE_ONLY = FALSE`). Students enter only their email and full name, and anyone with the link can take the exam.

To require invites again, set `INVITE_ONLY` to `TRUE`. The page then asks for the access code from the invitation email.

## Testing locally

**Test invite** (only used when `INVITE_ONLY` is `TRUE`), added to `Invites` by step 5:

| Email | Access code |
|---|---|
| `test.student@example.com` | `LANS01` |

1. Serve the folder from a terminal, rather than double-clicking the file:
   ```
   cd lanstitut-entrance-assessment
   npx serve -l 8080
   ```
   (or `python -m http.server 8080`)
2. Open one of these:
   - http://localhost:8080/?email=test.student@example.com&code=LANS01 (fields filled in)
   - http://localhost:8080 (type the email and code yourself)
3. Answer a few questions, submit, then check the `Responses` and `Results` tabs.

**Testing again with the same email:** each email can take the exam once. Delete the test row in `Results` and its rows in `Responses`, and set the invite's Status back to blank. You can also add more test rows to `Invites`, using any email and any code you choose.

**Preview without a backend:** while `ENDPOINT_URL` is not set, the page runs in **demo mode**. It has three made-up questions, accepts any email and code, and saves nothing.

**Before real students:** delete the test invite row.

## The Sheet

| Tab | Purpose |
|---|---|
| `Config` | Settings: active set, duration, schedule, invite-only, tab-switch warnings. Each row has a note. |
| `Questions` | The question bank and answer key. One row per question. |
| `Invites` | Who may take the exam: Email, Name, Access Code, Status. |
| `Results` | One row per student: status, tab switches, Part A, Part B, total, percentage, essay marking status, teacher review. |
| `Responses` | One row per answer: selected option or essay text, word count, correct?, marks, time spent. |

Config and question changes apply within 10 minutes. Use menu > **Apply Config / Questions changes now** to apply them at once.

### Questions columns

| Column | Meaning |
|---|---|
| Set | Name of the question set, e.g. `SET 2`. Students get the set named in `Config > ACTIVE_SET`. |
| Part | `A` (multiple choice) or `B` (essays). |
| Q No | Number within the part. |
| Type | `mcq` or `essay`. |
| Question, Instructions | Text shown to the student. Instructions are optional. |
| Option A–D | Choices for `mcq`. Two to four options. |
| Answer | The correct letter for `mcq`. |
| Marks | 1 per MCQ, 15 per essay in SET 2. |
| Min Words, Max Words | Word guidance for essays. |
| Rubric | Marking guidance for essays, for your marking process. Not shown to students. |
| Active | `FALSE` hides the question. It is then neither shown nor scored. |

- **To change a question:** edit its row.
- **To add a new paper:** add rows with a new Set name, e.g. `SET 3`, and change `ACTIVE_SET`.

> **SET 2 is incomplete.** The question paper PDF contains MCQs 1–34. The answer key also lists 35–40, but their question text is not in the PDF. Rows 35–40 are in the Sheet with the known correct answer and are switched off (`Active = FALSE`). For each of them: fill in the question and all four options, then set Active to `TRUE`. Until then, Part A is out of 34 marks.

## Inviting students

With `INVITE_ONLY = TRUE`, students take the exam only when you invite them:

1. Put the public link of `index.html` in **Config > ASSESSMENT_URL**.
2. Add rows to `Invites` with **Email** and **Name**. Leave the other columns blank.
3. Menu > **Send pending invites**. Each student gets an email with their own link, email and 6-character access code. Status becomes `sent`, then `started` and `completed` as they go.
4. To send an invite again, set Status to `resend` and run the menu item again.

The emails come from the Google account that owns the script. Google limits how many it can send per day: about 100 for a personal Gmail account, 1,500 for Google Workspace.

**Optional time window:**
- `TEST_START` sets when students can start, for example `2026-12-10T10:00:00+05:30`.
- `ENTRY_WINDOW_MINUTES` sets how long they can still start after that.
- If `TEST_START` is blank, students can start any time.

## During the exam

- **Questions and navigation:**
  - One question per screen.
  - **Save & go back** keeps a draft. **Submit answer** locks the answer.
  - Questions are shuffled within each part (`SHUFFLE_QUESTIONS`).
- **Saving:** each submitted answer is sent to the Sheet immediately.
- **Timer:** it runs on the server.
  - If the browser crashes, the student can reopen the link and continue with the time they have left.
  - When time is up, everything is submitted automatically.
- **Integrity:**
  - **Leaving the tab:** students get `TAB_SWITCH_LIMIT` warnings (default 2), and the next time the exam is submitted. Each time is counted in `Results > Tab Switches`.
  - **Copy, paste and drag-drop** are turned off.
  - **What this can't catch:** a second screen or a phone.
- **One attempt:** each email can take each set once.

## Marking

- **Part A:** marked when the answer arrives.
- **Part B:** stored in `Responses` with **Evaluation** = `pending` and **Marks** empty.
  - The essay text, word count, question and rubric (in `Questions`) are all in the Sheet, for whatever marking process you use.
  - To mark an essay: write the number in **Marks**. Optionally set **Evaluation** (for example `marked`) and **Feedback**.
  - Then run menu > **Recalculate all results**. `Results` shows Part B, the total, the percentage, and **Essay Marking** as `done` or `to mark (n)`.
- **Teacher override:** enter **Reviewed Total** and **Reviewed By** in `Results`. The percentage then uses the reviewed total.

**Evaluation column values in `Responses`:**

| Value | Meaning |
|---|---|
| `auto` | MCQ, marked automatically. |
| `pending` | Essay waiting to be marked. |
| `no_answer` | Empty answer: 0 marks. |
| `late` | The answer arrived after the time and grace period: 0 marks. |

## Results for the onboarding portal

```
GET <Web App URL>?action=results&key=<ADMIN_KEY>
GET <Web App URL>?action=results&key=<ADMIN_KEY>&email=student@gmail.com
```

These return JSON per attempt: `email`, `name`, `set`, `status`, `partA`, `partB`, `total`, `reviewedTotal`, `max`, `percentage`, `essayMarking`, `tabSwitches`, plus start and submit times. Call them from the server, never from the browser, because the key must stay secret.

## Not built yet

- Essay marking: this is your separate process.
- Sign-in with onboarding credentials. For now students use email and access code.
- Showing the score in onboarding, using the results endpoint above.
- Teacher mapping: still to be decided. `Reviewed By` is the hook for it.
- The admin live map and location capture from Altumind, and video answers.
