import { memo, useId } from 'react'
import type { Cover as Scene } from './issues.ts'

const sky = {
  moon: ['#132449', '#526ca1', '#ffae80'],
  marsh: ['#3d777b', '#acd2ba', '#ffe094'],
  peaks: ['#2d5681', '#82bbcc', '#e3f4ec'],
  city: ['#bb754e', '#f7bd83', '#ffdfa9'],
  books: ['#654c73', '#d4786d', '#ffc98e'],
  chip: ['#122839', '#1b5863', '#62bbb3'],
} satisfies Record<Scene, string[]>

// The same coordinates are used by the full cover and its cropped thumbnails.
const wave = (seed: number) => (Math.sin(seed * 131.47) * 8647.69 % 1 + 1) % 1
const ridge = (base: number, offset: number) =>
  'M-5 260 ' + Array.from({ length: 201 }, (_, i) => {
    const x = i * 5 - 5
    const y = base + 18 * Math.sin(x / 80 + offset) + 10 * Math.sin(x / 39 - offset)
      + 6 * Math.sin(x / 15 + offset) + 5 * wave(i + offset)
    return 'L' + x + ' ' + Math.round(y)
  }).join(' ') + ' V260 Z'

function Telescope({ x, y, scale }: { x: number; y: number; scale: number }) {
  return <g transform={`translate(${x} ${y}) scale(${scale})`} fill="#0c1d37" stroke="#0c1d37">
    <path d="M-50 110H42L27 104H-40ZM-28 104L-13 28H10L28 104H12L6 78H-7L-15 104Z"/>
    <path d="M-19 98L15 49M-15 48L19 98M-25 102H25M-24 87H22M-16 66H16M-14 53H14" fill="none" strokeWidth="3"/>
    <path d="M-10 41V21H13V42Z"/>
    <g transform="rotate(-29 0 12)">
      <path d="M-101 -30Q-94 8 -22 29Q0 37 25 29Q86 9 101 -30Z"/>
      <path d="M-93 -20L-13 35H13L92 -20M-54 13L-8 38H8L56 13" strokeWidth="3" fill="none"/>
      <ellipse cy="-30" rx="101" ry="16" fill="#40567c" strokeWidth="3"/>
      <ellipse cy="-30" rx="92" ry="11" stroke="#9fa5b2" fill="#203859"/>
      <path d="M-98 -31Q0 -62 98 -31" stroke="#ffcf91" strokeWidth="2" fill="none"/>
      <g fill="none" strokeWidth="2.5">
        <path d="M-80 -29L0 -106L82 -29M-22 -20L0 -106L40 -22M0 -106V-32M-80 -29L80 -29"/>
        <path d="M-15 -95H15M-8 -101H8M-2 -117V-103"/>
      </g>
      <rect x="-6" y="-111" width="12" height="14" rx="2"/>
      <circle cx="-2" cy="-118" r="2.7" fill="#ffa05a" stroke="none"/>
      <path d="M-98 -24Q4 4 98 -24" stroke="#72809b" fill="none"/>
    </g>
    <rect x="-15" y="30" width="29" height="13" rx="2"/>
    <path d="M-25 99L-10 45M-11 40H10" stroke="#c38e78" strokeWidth="1.5"/>
  </g>
}

function Silicon() {
  return <g transform="translate(500 123) rotate(-13)">
    {Array.from({ length: 17 }, (_, i) => {
      const y = (i - 8) * 7
      const jog = (i - 8) * 11
      return <g key={i} fill="none" stroke={i % 3 ? '#8fcec0' : '#ffc680'} strokeWidth="1.4" opacity={i%2 ? .85 : .55}>
        <path d={`M-560 ${y+jog} H${-220+i*3} l${Math.abs(jog)} ${-jog} H-59 M60 ${y} H${160-i*3} l${Math.abs(jog)} ${jog} H560`}/>
        <circle cx={-260-i*4} cy={y+jog} r="3"/><circle cx={230+i*4} cy={y+jog} r="3"/>
        <path d={`M${y} -75V-200M${y} 75V200`}/>
      </g>
    })}
    <rect x="-84" y="-84" width="168" height="168" rx="12" fill="#112838" stroke="#86c5b5" strokeWidth="2"/>
    <rect x="-71" y="-71" width="142" height="142" rx="6" fill="#356569" stroke="#ffc389"/>
    {Array.from({ length: 64 }, (_, i) => <rect key={i} x={i%8*16-63} y={Math.floor(i/8)*16-63} width="14" height="14"
      fill={['#90d4b8','#eab07e','#144458','#306063'][Math.floor(wave(i)*4)]}/>)}
    <rect x="-34" y="-34" width="68" height="68" fill="#132c3d" stroke="#b7e6c6"/>
    <path d="M-21 14L0 -18L21 14Z" fill="none" stroke="#ffcf92" strokeWidth="3"/>
  </g>
}

function Town({ night }: { night: boolean }) {
  return <g>
    {Array.from({length: 27}, (_, i) => {
      const x = i * 38 - 20, y = 70 + Math.round(wave(i)*120)
      return <g transform={`translate(${x} ${y})`} key={i}>
        <rect width="48" height="230" fill={night ? '#3f3553' : '#944f3d'}/>
        <path d="M0 0H15V230H0Z" fill={night ? '#6f4f69' : '#ce7860'}/>
        <path d="M29 -16V0" stroke="#663753" strokeWidth="2"/>
        {Array.from({length: 12}, (_, j) => <rect key={j} x={21 + (j%3)*8} y={12+Math.floor(j/3)*17} width="4" height="8"
          fill={wave(i*j)>.45 ? '#ffd28e' : '#342c46'}/>)}
      </g>
    })}
    {night && <g fill="#231f38"><path d="M0 0H960V20H0ZM0 216H960V244H0ZM214 0H228V244H214ZM660 0H675V244H660Z"/>
      {Array.from({length:14},(_,i)=><rect key={i} x={240+i*25} y={148-45*wave(i)} width={22} height="120" rx="2"
        fill={['#342640','#874450','#d67a51','#222a40'][i%4]}/>)}
    </g>}
  </g>
}

export const Cover = memo(function Cover({ scene, thumbnail = false }: { scene: Scene; thumbnail?: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const colors = sky[scene]
  const moon = scene === 'moon'
  const lake = scene === 'marsh'
  const town = scene === 'books' || scene === 'city'
  return <svg className="br-cover" viewBox={moon && thumbnail ? '423 0 390 244' : '0 0 960 244'} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id={id+'sky'} x2="0" y2="1">
        <stop stopColor={colors[0]}/><stop offset=".59" stopColor={colors[1]}/><stop offset=".92" stopColor={colors[2]}/>
      </linearGradient>
      <linearGradient id={id+'sun'} x2="0" y2="1"><stop stopColor="#fff2c4"/><stop offset="1" stopColor="#ff955d"/></linearGradient>
      <radialGradient id={id+'halo'}><stop stopColor="#ffce8e" stopOpacity=".65"/><stop offset="1" stopColor="#ffb37d" stopOpacity="0"/></radialGradient>
      <filter id={id+'paper'}><feTurbulence type="fractalNoise" baseFrequency=".64" numOctaves="3" stitchTiles="stitch"/></filter>
    </defs>
    <path fill={`url(#${id}sky)`} d="M0 0H960V244H0Z"/>
    {moon && <>
      {Array.from({length: 145}, (_, i) => <circle key={i} cx={wave(i)*960} cy={wave(i*19)*151} r={.3+wave(i*11)*1.2} fill="#fffbdd" opacity={.18 + wave(i*12)*.77}/>)}
      <g stroke="#fcf2d2" fill="none" opacity=".45">
        <path d="M117 124Q433 -127 874 85M119 129Q488 -110 908 124" strokeWidth=".6" strokeDasharray="3 6"/>
        <path d="M420 99L533 38M102 93L177 51" strokeWidth="1.2" />
      </g>
      {[164,393,532,827].map((x,i)=><path key={x} transform={`translate(${x} ${[58,32,39,105][i]})`} d="M-7 0L-1 -1L0 -8L1 -1L7 0L1 1L0 8L-1 1Z" fill="#ffecbf"/>)}
    </>}
    {scene !== 'chip' && <g transform={`translate(${moon ? 308 : 526} ${moon ? 135 : 119})`}>
      <circle r="178" fill={`url(#${id}halo)`}/>
      <circle r={moon ? 65 : 79} fill={`url(#${id}sun)`}/>
      {moon && <g fill="#f0ae7f" opacity=".33">
        {[[28,10,15], [-29,-18,14], [-44,2,6], [10,-34,8], [33,-18,6], [-4,29,10], [-21,14,6]].map(([x,y,r])=><circle key={x} cx={x} cy={y} r={r}/>)}
      </g>}
    </g>}
    {scene === 'chip' ? <Silicon/> : <>
      <path d={ridge(163, 1)} fill={lake ? '#5d948c' : '#797fa0'}/>
      <path d={ridge(180, 2)} fill={lake ? '#367573' : '#465983'}/>
      <path d={ridge(213, 4)} fill={lake ? '#164b50' : '#223760'}/>
      {scene === 'peaks' && <>
        <path d="M80 244L269 80L318 101L444 27L536 124L599 78L792 244Z" fill="#243e60"/>
        <path d="M80 244L269 80L318 101L444 27L536 124L599 78L606 131L577 117L530 179L440 65L386 158L368 116L249 199L272 114Z" fill="#dcf4f3"/>
      </>}
      {moon && <><Telescope x={616} y={128} scale={.89}/><Telescope x={774} y={167} scale={.48}/><Telescope x={859} y={182} scale={.29}/></>}
      {lake && <>
        <path d="M0 175H960V244H0Z" fill="#68a69c"/>
        {Array.from({length:38},(_,i)=><rect key={i} x={435+137*wave(i)} y={177+70*wave(i*6)} width={10+49*wave(i*7)} height="2" fill="#ffe49d"/>)}
        {Array.from({length:13},(_,i)=><path key={i} d="M-21 -4Q-8 -9 0 4Q6 -11 23 -10Q7 -6 0 9Q-11 -5 -21 -4" fill="#14354a" transform={`translate(${225+34*i} ${40+90*wave(i)}) scale(${.4+wave(30+i)})`}/>)}
      </>}
      {town && <Town night={scene === 'books'}/>}
      {!town && <path d="M0 190L79 195L145 214L224 207L321 230L430 217L506 222L604 209L677 214L743 204L852 209L960 184V244H0Z" fill={lake?'#183b38':'#101f39'}/>}
    </>}
    <path filter={`url(#${id}paper)`} opacity=".16" d="M0 0H960V244H0Z" style={{mixBlendMode:'soft-light'}}/>
  </svg>
})
