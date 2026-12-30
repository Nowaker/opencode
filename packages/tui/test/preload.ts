// A test started from a Vibeterm tab inherits that tab's own time zone socket, and an app under test would set the
// viewer's zone from it in the middle of a test.
delete process.env.VIBETERM_VIEWER_TIME_ZONE_SOCKET
