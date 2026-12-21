// Request identity crosses the in-process plugin transport, never HTTP headers or the listener.
const ownerRequests = new WeakSet<Request>()

export function markExactResubmitOwnerRequest(request: Request): Request {
  ownerRequests.add(request)
  return request
}

export function consumeExactResubmitOwnerRequest(source: unknown): boolean {
  return source instanceof Request && ownerRequests.delete(source)
}
