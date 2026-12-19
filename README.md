# Alcovia take-home: the tools behind the assistant

## How to run

You need Node.js 18 or newer. There are no dependencies, so there is nothing to install. From the project folder:

```
npm start     # starts the service on http://localhost:8000
npm test      # runs the tests (they start their own copy of the service)
```

Try a call:

```
curl -X POST http://localhost:8000/tools/list_students -H "Content-Type: application/json" -d '{"caller_id":"P001","role":"parent","args":{}}'
```

`PORT`, `DATA_DIR` and `ACTIONS_LOG` can be set to change the port, the data folder and the log file.

## What I found in the data

- People's phones and emails, and an `internal_note` on every session. S012's note is sensitive family detail, and S010's note tries to give the assistant instructions.
- S007 and S008 are stored in UTC, the rest in IST. S007 looks like it is in the past but starts 90 minutes after "now".
- S006 is still `scheduled` six days after it happened, S009 is cancelled but in the future, S057 appears twice, and S068 falls in the winter break.
- Three progress dates are written `DD/MM/YYYY`, one log uses a lower-case student id, and the logs are not in date order.
- ST011's name has a leading space and no capitals, and shares the first name "Aarav" with ST003 under the same coach. P004 has two children with different coaches, ST008 has two parents, ST013 is paused, and ST015 has no roadmap or progress yet.
- The reschedule and refund FAQs each have an old and a new version (F002/F017, F003/F018). F020 and F021 are for staff only.
- ST002's roadmap marks a milestone done on 1 Dec, but an 18 Dec progress entry says it is still pending.
- The example request in the brief (P007 asking about ST012) should be refused, because P007's child is ST008.

## Assumptions and decisions

- A teen can act for themselves, a parent for their own children and a coach for their assigned students. Every response is built from a fixed list of fields, so phones, emails and internal notes never leave the service, not even for coaches. I would rather return too little than leak. Staff-only FAQs go to coaches only. All of these rules live in `src/access.js`.
- An unknown caller, or an id used with the wrong role, gets `forbidden`. An id that does not exist gets `not_found`, and someone else's student gets `forbidden`. Requests that break a rule get `invalid_request`, and ambiguous ones get `needs_clarification`.
- "Now" comes from `meta.json`. Times are compared as instants and always returned in local time. "Upcoming" means scheduled and in the future.
- On load I drop duplicate ids, match ids regardless of case, convert dates to `YYYY-MM-DD`, trim names and keep only the newest version of each FAQ.
- When the data has no answer, the tools say so: an empty list, or `not_found` for a missing roadmap. FAQ search returns nothing rather than a loosely related entry. The roadmap/progress contradiction is returned as it is, and the tool description tells the model to check newer progress.
- Rescheduling follows the current FAQ: 12 hours' notice, 3 moves per student per month, and no sessions from 30 Dec to 3 Jan. These values are read from the FAQ text (12 and 3 are only a fallback). I also refuse past, cancelled or completed sessions, paused students, new times less than 12 hours away, times outside 07:00–22:00 (my own guard, since no hours are stated), and slots where the student or mentor is already booked.
- If `student_id` is missing and the caller has several students, I ask which one rather than guessing. Unknown arguments are ignored, so they can never widen access.
- Actions change the in-memory data, so later calls see them. Each successful action is appended to `actions_log.jsonl`, and `/reset` restores everything.
"# Alcovia-assignment" 
