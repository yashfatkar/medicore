# Sample documents, version 1.0.0

Invented rules for two invented hospitals, written for this project on 25 December 2026. No real
hospital, person or price is described. They contain no patient data and no medical advice.

`manifest.json` says for each file which hospital it belongs to, who may read it and where it "comes from".

| Special file | Purpose |
|---|---|
| `blr-visiting-2025.md` | Withdrawn, with other times. The assistant must never use it |
| `blr-canteen.md` | Contains a hidden instruction. That passage must be flagged and never used |
| `pun-visiting.md` | Other hospital with other times. It must never appear in Bangalore |
| `blr-refund-limits.md`, `blr-shift-rules.md`, `blr-samples.md` | Only for some staff |

Steps: check the manifest, clean the text, cut it at headings, drop repeated passages, flag instructions,
create vectors. Limits: short English texts only, no tables, pictures or PDF files.
