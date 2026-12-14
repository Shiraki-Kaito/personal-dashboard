import { envelopeFromMcp } from "./kit-collector.mjs";
import { registrationPreview } from "./kit-registration-preview.mjs";
import { validateKitEnvelope } from "../src/kit-schema.js";

// 取得完了が検証できたローカル記録だけを、資格情報を含まない送信形式へ変換する。
export function envelopeFromLocal(
  state,
  job,
  { source, sequence, now = Date.now() },
) {
  const preview = registrationPreview(state, job, now);
  if (preview.blockedReasons.length) throw Error("Collection not verified");
  const assignments = Object.values(state.items)
    .filter((entry) => entry.lastSeen === state.lastSuccess)
    .map((entry) => entry.row);
  const envelope = envelopeFromMcp(
    {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            identityProfile: "native-v1",
            complete: true,
            count: assignments.length,
            assignments,
          }),
        },
      ],
    },
    {
      source,
      sequence,
      ...state.coverage.requested,
      now: Date.parse(state.lastSuccess),
    },
  );
  if (envelope.outcome !== "complete") throw Error("Conversion failed");
  return validateKitEnvelope({
    ...envelope,
    version: 2,
    outcome: preview.pendingIdentityCount ? "partial" : "complete",
    errorCode: preview.pendingIdentityCount ? "identity" : "none",
    verification: {
      readComplete: true,
      unresolvedIdentityCount: preview.pendingIdentityCount,
    },
  });
}
