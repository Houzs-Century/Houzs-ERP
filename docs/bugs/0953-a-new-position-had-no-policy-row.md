## A new position had no policy row, so its access followed names [medium]

<!-- area: Auth + permissions -->
<!-- status: fixed -->

**Symptom.** What a newly created position could open depended on its department's current name.

**Root cause (traced).** `POST /api/positions` inserted only the position; without a `position_policy` row the resolvers fall back to the position and department names.

**Fix.** The row is written with the position.

**Ref.** Access follow-up, 2026-12-26.
