# Bay Area technology locations — dated sample (V6)

Study window: 2000–2025. One row represents a named worksite or operator/site record, including biotechnology and manufacturing. County GEOIDs match the housing and demographics schema. This is a nonrepresentative sample, not a census of technology employers.

## V5 filtering
Retained 39 of 56 V4 rows with a nonblank opening_year; removed 17 undated rows. Seven counties remain represented; Napa and Sonoma have no retained records. Missing records do not imply absence of technology activity. No fixed 100-row target is assumed. No historical facts or coordinates were newly verified in this revision.

## Fields and interpretation
- opening_year: site opening, move-in, or historical start year, not company founding or first county presence. Some dates are proxies or announcements (e.g. Yelp planned move, NVIDIA Voyager building completion); see notes. These are not independently confirmed occupancy dates.
- observed_year: dated evidence of presence, not a substitute for opening_year.
- closing_year: blank means unknown, not necessarily still open.
- latitude and longitude: blank until verified; some addresses are campus or city-level only.
- source_url and notes: carried forward from V4; sources have not been fully rechecked. Normalize historical company names before company-level counting. Multiple Uber locations are not distinct companies.
- Genentech/Lonza Vacaville: 2024 operator transfer at one physical site, not new construction; avoid double-counting. For year-end operator counts treat the transfer closing year as exclusive.

## Validation and next steps
Run `python3 DataFolder/tech_company_data/validate_tech_companies.py` from repository root. Checks structure, required opening years, county codes, duplicates and basic ranges, not historical truth. Verify dates, closures, addresses and coordinates before mapping. Do not infer continuous active-site presence from unknown closing years or infer causal effects on housing or demographics from these counts. No database or website changes are included.

## V6 expansion
Added 16 dated records from corporate announcements, reporting and the Hacienda business park historical timeline. Business park and city-level locations are not precise map points. Google Palo Alto closure corrected to 1999. Earlier records otherwise retained without full re-verification. No coordinates added. Napa and Sonoma remain uncovered; do not interpret missing coverage as zero activity.
