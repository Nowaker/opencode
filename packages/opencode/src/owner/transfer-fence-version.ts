export const SessionTransferFenceVersion = 4 as const
// Whether this OpenCode knows a linked resubmission's recovery pause. Kept apart from the fence, which compares for
// equality: a bump there would refuse moves to every machine not yet updated.
export const LinkedResubmissionRecovery = 1 as const
