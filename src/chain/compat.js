// Differences between Kaspa SDK builds, kept in one place.
//
// createTransaction's fifth argument was a signature-operation count (a number) up to the 17 Nov 2026 SDK. Newer builds take a compute commit
// instead (ComputeCommit.fromSigOpCount(n) for a version-0 transaction, fromComputeBudget(n) for version 1) and a sixth argument, the version.
// Passing the old number to a newer build throws "supplied argument is not an object".

/** The fifth argument of kaspa.createTransaction for `n` signature operations, in the form this SDK build expects. */
export const sigOps = (kaspa, n) => (kaspa.ComputeCommit && kaspa.ComputeCommit.fromSigOpCount ? kaspa.ComputeCommit.fromSigOpCount(n) : n);
