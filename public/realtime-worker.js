// Realtime heartbeat ticker for Drop (see src/backend/supabase.ts).
// The same script realtime-js would otherwise load from a blob: URL, which
// the CSP blocks. Worker timers aren't throttled like a hidden tab's, so
// the socket's heartbeat keeps going in the background.
addEventListener('message', (e) => {
  if (e.data.event === 'start') {
    setInterval(() => postMessage({ event: 'keepAlive' }), e.data.interval)
  }
})
