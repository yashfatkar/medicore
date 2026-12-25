# Workflow and waiting list (Assessment 07)

## Status steps

```mermaid
stateDiagram-v2
  [*] --> held: offered from the waiting list
  [*] --> booked: normal booking
  held --> booked: accepted
  held --> cancelled: declined or expired
  booked --> checked_in
  booked --> no_show
  booked --> cancelled
  checked_in --> in_progress: doctor starts the visit
  checked_in --> cancelled
  in_progress --> completed: doctor completes the visit
  in_progress --> cancelled: visit opened by mistake
```

| Record | Allowed steps |
|---|---|
| Visit | open to completed or cancelled |
| Prescription | active to completed or cancelled |
| Lab order | ordered to collected to resulted; cancelled before a result |

The API gives a helpful message, and a database trigger enforces the same steps.

## Booking checks, in order

1. May this person book for this patient?
2. Is the doctor active?
3. Is the time inside working hours, on the hospital's own clock?
4. Is the doctor on leave?
5. Is the doctor free, and is the patient free? PostgreSQL decides this during the insert.

A booking and a change of leave for the same doctor wait for each other, so they cannot
both succeed for the same time.

## Time zones

Times are stored as exact moments. Working hours are stored as local clock times and
converted with the hospital's time zone. Hours that do not exist when clocks change are skipped.

## Waiting list

1. A patient joins for one doctor and a range of dates.
2. When an appointment is cancelled or moved, the first suitable patient gets an offer.
   The slot is **held** as an appointment, so nobody else can book it.
3. The offer ends after 2 hours, or 1 hour before the start if that is sooner.
   Slots starting within 2 hours are not offered.
4. If it is declined or expires, the next patient gets it. The first patient keeps the
   place in the queue but is not offered the same slot again.

## Limits

- Patients get a message about an offer only if they agreed to messages.
- A slot that becomes free because leave is deleted or hours are extended is not offered.
- `ALLOW_EARLY_CHECK_IN` is on in the local Compose file so that the demo can run on any day.
