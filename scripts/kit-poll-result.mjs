import { mergeLocalPoll } from "./kit-local-state.mjs";

// Publish a complete snapshot only when both requested collections succeeded.
// Known unresolved identities are review records, not a failed network request.
export function finishKitPoll(previous, data, supplemental, now) {
  const mainSucceeded = data?.complete === true && data.failedCourses === 0;
  const supplementalSucceeded = mainSucceeded && supplemental?.error === null;
  const currentSupplemental = supplementalSucceeded
    ? supplemental
    : {
        ...(previous?.supplemental || { count: 0, verified: 0, review: [] }),
        at: now,
        complete: false,
        error: mainSucceeded ? "fetch-or-verification-failed" : "not-collected",
      };
  const state = mergeLocalPoll(
    previous,
    supplementalSucceeded ? data : { ...data, complete: false },
    now,
  );
  state.supplemental = currentSupplemental;
  state.coverage = data?.coverage;
  return state;
}
