import { auditSourceRows } from "./kit-local-state.mjs";
// Unknown rows stay in a separate review list, never receive a made-up task ID.
export function partitionSupplemental(raw, links, result) {
  const verified = [],
    review = [];
  for (let i = 0; i < result.assignments.length; i++) {
    const row = result.assignments[i];
    try {
      auditSourceRows({ rows: [raw.rows[i]] }, links, {
        count: 1,
        assignments: [row],
      });
      verified.push(row);
    } catch {
      review.push({
        course: row.course,
        title: row.title,
        deadline: row.deadline,
        reason: row.identityReason || "source-mismatch",
      });
    }
  }
  return { verified, review };
}
