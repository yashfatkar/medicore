# FHIR exchange and messages (Assessment 08)

```mermaid
flowchart LR
  E[Booking, move, cancel, free time] -- same transaction --> T[(Outbox tables)]
  D[Doctor sends records] -- same transaction --> T
  W[Worker] -- takes due rows --> T
  W -- FHIR R4 bundle --> H[Other hospital]
  W -- text --> M[Email and SMS provider]
  M -- signed report --> A[API] --> T
```

Locally, one **sandbox** plays the other hospital and the provider. Open http://localhost:4010 to read
the messages and to simulate a breakdown. It keeps everything in memory and reaches nobody.

## FHIR R4 resources

| MediCore | FHIR | Notes |
|---|---|---|
| Patient | Patient | Name, sex, birth date, patient number with the hospital's own system address |
| Appointment | Appointment | `checked_in` is `checked-in`, `completed` is `fulfilled`, `no_show` is `noshow` |
| Visit | Encounter | `open` is `in-progress`, `completed` is `finished`, class `AMB` |
| Lab result | Observation | Only the valid value; a corrected one has the status `corrected` |

The last 12 months are sent. **Notes, diagnoses, prescriptions, bills and phone numbers are never sent.**

## Decisions

- **Outbox instead of sending at once.** The message is saved in the same transaction as the booking. If the
  booking fails there is no message, and if the provider is down the booking still works.
- **Safe repeats.** A worker leases a row for one minute. If it stops halfway, another one repeats the work with the
  same key, and the partner ignores the copy. FHIR uses PUT with fixed ids, so a repeat updates and never copies.
- **Growing pauses between attempts:** 10 seconds up to 2 hours, 7 attempts. After a failure the round ends, so a
  partner in trouble is not flooded. A clear refusal (such as 422) is not repeated.
- **Consent is checked twice,** when the work is created and just before it is sent.
- **Old news is not sent.** If the appointment changed while the message waited, it is skipped.
- **Messages say little:** hospital and time, but no doctor, department or reason, because others may see the phone.
  Addresses and texts are not stored in the message table.
- **Delivery reports need a signature** (HMAC-SHA256) over the time and the exact text, at most 5 minutes old.
- **Data from outside is not trusted.** Each result must be readable and carry exactly this patient's number and
  hospital. Everything else is left out and counted. Results are shown, marked as unchecked, and not saved.
- **No free addresses.** The partner's address comes from the settings, never from a request.

## Try a breakdown

1. Open http://localhost:4010 and press **Broken**.
2. Book an appointment for a patient who agreed to messages. The booking works.
3. Log in as the administrator and open **Messages**: it is waiting, with the time of the next attempt.
4. Press **Working**. The worker sends it at the next attempt, once.

## Limits

- The sandbox checks the main FHIR rules only. The bundles were not tested with the official HL7 validator
  or a real hospital server.
- Lab codes are MediCore's own, not LOINC.
- One partner hospital is supported. Records that were sent cannot be called back.
- A row whose worker stops is repeated after one minute.
- Reminders go out during the last 24 hours before the appointment, also at night.
