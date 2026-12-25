# Screens (Assessment 01)

Next.js App Router, TypeScript, Tailwind CSS, TanStack Query for server data, and
React Hook Form with Zod for the larger forms.

## What each role sees

| Role | Screens |
|---|---|
| Patient | Appointments, booking, waiting-list offers, own records, bills, consent |
| Reception | The day, patients, registration, booking, consent, waiting list |
| Doctor | Own day, patients in care, visit with notes, diagnoses, prescriptions and lab orders, sharing with another hospital |
| Nurse | The day of the department, check-in, patient records in care |
| Laboratory | Samples to collect, results, corrections, file check |
| Billing | Patients, bills, simulated payments |
| Administration | Staff, departments, working hours, leave, reports, messages, file check, audit log |

Everybody also has **Ask MediCore**. Doctors and nurses can prepare a patient overview.

## Decisions

- **The API decides, the screen only guides.** Hiding a button is not security. Each rule
  is enforced again by the API (see [Security](security.md)).
- **One address for the browser.** Next.js passes `/api/v1` to the API, so the login cookie
  is first-party and no cross-site access is needed.
- **The access token lives in memory only.** After a reload, the HttpOnly cookie gets a new one.
  A browser lock lets only one tab do this at a time, because each refresh token works once.
- **Logout and login clear all loaded data,** so the next person at a shared computer sees nothing.
- **Sending twice is safe.** Booking, bills and payments reuse the same Idempotency-Key
  until the content changes.
- **Times use the hospital's clock,** not the clock of the viewer's computer.
- **The lab types the patient number from the tube.** The screen does not show it, so it cannot
  simply be copied. The API refuses a number that does not match.
- **Lab values show "above" or "below the range" only.** MediCore gives no medical opinion.
- **Accessibility:** real buttons, labels and dialogs, visible focus, errors linked to their
  field, status shown with words and not only colour, and a layout that works on a phone.
  The typeface, Atkinson Hyperlegible, is made for readers with low vision.

## Limits

- An interrupted page reload can lose the new login cookie. The person must then log in again.
- A prescription is entered one medicine at a time.
- The start pages do not update by themselves; they reload after an action or when the
  window gets focus again.
