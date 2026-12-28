export function IsometricIllustration({ kind }: { kind: 'workspace' | 'trash' | 'tools' }) {
  return (
    <svg
      aria-hidden="true"
      width="64"
      height="48"
      viewBox="0 0 80 60"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {kind === 'workspace' && (
        <>
          <path d="M10 22.5v13q0 2 3 4l21 12q6 3.5 12 0l21-12q3-2 3-4v-13" fill="currentColor" fillOpacity=".09" />
          <path d="M10 29q0 2 3 4l21 12q6 3.5 12 0l21-12q3-2 3-4" />
          <path d="M13 19 34 7q6-3.5 12 0l21 12q6 3.5 0 7L46 38q-6 3.5-12 0L13 26q-6-3.5 0-7Z" />
          <path d="m33 17 16 9m-22-5 10 5.5" />
        </>
      )}
      {kind === 'trash' && (
        <>
          <path d="M16 19 20 43q.5 3 4 5l11 6q5 2.8 10 0l11-6q3.5-2 4-5l4-24" fill="currentColor" fillOpacity=".05" />
          <path d="M19 15.5 34 7q6-3.5 12 0l15 8.5q6 3.5 0 7L46 31q-6 3.5-12 0l-15-8.5q-6-3.5 0-7Z" />
          <path d="m25 17 11-6q4-2.25 8 0l11 6q3.5 2 0 4l-11 6q-4 2.25-8 0l-11-6q-3.5-2 0-4Z" fill="currentColor" fillOpacity=".12" />
        </>
      )}
      {kind === 'tools' && (
        <>
          <path d="M26 24 49 20M26 36 49 40" />
          <Tile x={17} y={28} />
          <Tile x={58} y={12} />
          <Tile x={58} y={44} />
        </>
      )}
    </svg>
  )
}

function Tile({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path d="M-14 0v4q0 1.5 2 2.5l8 4.5q4 2.25 8 0l8-4.5q2-1 2-2.5V0" fill="currentColor" fillOpacity=".09" />
      <path d="m-12-2.5 8-4.5q4-2.25 8 0l8 4.5q4 2.5 0 5L4 7q-4 2.25-8 0l-8-4.5q-4-2.5 0-5Z" />
    </g>
  )
}
