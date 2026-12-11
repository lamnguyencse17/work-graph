import type { ErrorReport } from "@/lib/errors";

/**
 * The engine's refusal as a person reads it: its own sentence, then the
 * structured issue list it sent beside it. Every surface that reports a failed
 * call renders this, so the alert markup and the list keys stay in one place.
 */
export function ErrorList({ report }: { report: ErrorReport | null }) {
  if (report === null) return null;
  return (
    <div className="form-error" role="alert">
      <p>{report.message}</p>
      {report.issues.length === 0 ? null : (
        <ul>
          {report.issues.map((issue, index) => (
            <li key={`${index}-${issue}`}>{issue}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
