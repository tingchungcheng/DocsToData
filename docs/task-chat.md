# Chat tools

Type `#` in the chat to pick a tool. A signed-in message with no tool picked, and `#task`, go through one short model call first. That call sees the PDFs already filtered in the chat, then chooses the tool.

`#summarize`, `#compare`, `#plan`, and `#bruh` stay on the tool you picked. They do not go through that call.

## Tools

| Tool | What it does |
| --- | --- |
| (none) | Ask about the filtered PDFs, or work the task board. The model chooses. |
| `#task` | Same choice, with the task board in mind. The model can still answer from the PDFs when the sentence is a question about them. |
| `#summarize` | Summary report of the filtered PDFs: parties, amounts, dates, scope, and anything that needs attention. You can download it. |
| `#bruh` | The same documents, in short plain sentences. |
| `#compare` | Side-by-side comparison of two or more PDFs: offer, price, terms, risks, and which option is the better choice. |
| `#plan` | Read a project request, suggest next steps, and add or update the card on the Projects board. |
| `#clear` | Clear this chat. The selected PDFs stay. This one never calls the model. |

Guest mode does not call the model. `#task` there is read in the browser. Asking, uploading, and saving stay off until you sign in.

## How a signed-in message is routed

The filtered PDFs come first. The chat then sends `POST /route` with:

- the PDF search text, when the document picker has one
- up to 12 of the checked PDFs (the ones matching that search, when it matches any)
- the one project those files belong to, when they agree
- the project names on the Projects board
- a short snapshot of the task board: ticket, column, project, title

The model replies with one intent:

| Intent | What happens next |
| --- | --- |
| `task` | The action below is applied on the Tasks board. Nothing is retrieved from the PDFs. |
| `qa` | `/query` answers from the filtered PDFs. |
| `summarize` | The summarize tool runs on those PDFs. |
| `compare` | The compare tool runs on those PDFs. It needs at least two. |

A question then continues into the usual answer, so it takes this short call plus the answer call. A task check stops after the short call. The first "Thinking locally…" is the choice.

If `/route` fails or returns nothing usable, a plain question is still answered from the PDFs. `#task` falls back to the browser parser described at the end of this page.

```
Any todo task of this project?
        │
        ▼
filtered PDFs + open project + board snapshot
        │
        ▼
POST /route
        │
        ├── task ──► the Tasks board
        │
        └── qa / summarize / compare ──► /query on those PDFs
```

| File | Job |
| --- | --- |
| `rag/route_intent.py` | The prompt, and how the model's JSON is read. |
| `backend/app.py` | `POST /route`. |
| `frontend/js/uploadRag.js` | Sends the filtered files, then runs the chosen tool. |
| `frontend/js/tasks.js` | Applies a task action on the board. |
| `frontend/js/commands.js` | The `#` menu, and the browser parser used as a fallback. |

## Task action

When the intent is `task`, the model also returns one action. The browser applies it. Unused fields stay `null`.

```json
{
  "intent": "task",
  "action": {
    "action": "list",
    "title": null,
    "ticket": null,
    "status": "todo",
    "due_date": null,
    "start_date": null,
    "description": null,
    "project_name": "Nimbus Portal",
    "query": null,
    "overdue": false,
    "due_within_days": null
  }
}
```

`action` is one of:

| Action | Effect |
| --- | --- |
| `list` | Show the cards that match the status, project, due window, or words. |
| `save` | Add a card, or update the one card that matches a ticket or title. |
| `done` | Move that one card to Done. |
| `drop` | Delete that one card, after the blur confirm. |

`status` is `todo`, `in_progress`, `review`, or `done`. `todo` is the To do column. `review` is In review / Blocked.

A project name is accepted only when it matches one project on the board. `Nimbus` matches `Nimbus Portal` when that is the only Nimbus project. `this project`, `the project`, and `here` mean the project of the filtered PDFs.

With the Nimbus request, SR1, SR3, and sign-off PDFs checked, `Any todo task of this project?` is a list of To do cards for Nimbus Portal. An In progress card on that project stays out of the reply.

A list matches a ticket exactly, then an exact title, then a single title that contains the words. Several matches, or none, write nothing.

`save` uses the title, and any due date, start date, description, project, and column the model set. `done` and `drop` do not rename the card.

## Delete

`drop` uses the same dialog as the board. The backdrop blurs, Cancel is focused, and Escape, the backdrop, or Cancel leaves the card where it is.

## Where cards are stored

| Who | Tasks | Projects | Reports |
| --- | --- | --- | --- |
| Signed in | `data/tasks/<id>.json`, or `data/projects/<project id>/tasks/<id>.json` when the card has a project | `data/projects/<project id>/project.json` | `data/projects/<project id>/reports/` when a project is open, otherwise `data/workspace/` |
| Guest | Memory for this visit. Reload clears them. | This browser, `localStorage` key `d2d.projects.v1` | Not saved |

Ticket numbers are counted in `data/tasks/_seq` and are not reused. An older `data/tasks.db` is copied into these folders once; the database file is left in place. A cloud model still reads and writes the same folders. Cloud storage is shown in Settings and stays off until the work itself should move to the cloud.

## Examples

| You type | Result |
| --- | --- |
| `What is the total budget?` | An answer from the filtered PDFs. |
| `Any todo task of this project?` | To do cards for the project those PDFs belong to. |
| `What are the tasks we have right now and what are their status?` | Every card, with its column. |
| `What's overdue?` | Cards due before today that are not Done. |
| `Add a task to send the invoice` | A new To do card. |
| `Call the client by Friday for Harbor` | A new card, due Friday, on Harbor Inventory. |
| `Mark TASK-001 done` | That ticket moves to Done. |
| `Delete the quotation` | Blur confirm, then delete the one matching card. |
| `#summarize` | Summary report of the filtered PDFs. You chose this tool. |
| `#clear` | This chat is emptied. The PDFs stay selected. |

## Browser fallback

Guests, and a `#task` sentence whose `/route` call fails, are read in the browser by `parseTaskAction`. It fills the same action object.

It picks the action from the start of the sentence: list, then delete, then done, then add. Anything else is a new card, or an update when it names one existing card. A question about tasks, status, or the board is a list, including a trailing `?`.

It then reads overdue, this week, a column name, `this project`, and a project name. `this project?` still counts. Words that only ask the question (`what`, `task`, `status`, `here`) are not used as a search.
