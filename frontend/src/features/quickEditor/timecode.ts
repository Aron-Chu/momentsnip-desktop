/** mm:ss.t, the editor's one clock format. */
export function formatClock(seconds: number): string {
  // Whole tenths first: 4.3 - 4 is 0.2999…, which would read as .2.
  const tenthsTotal = Math.floor(Math.max(0, seconds) * 10);
  const mins = Math.floor(tenthsTotal / 600);
  const secs = Math.floor(tenthsTotal / 10) % 60;
  const tenths = tenthsTotal % 10;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}
