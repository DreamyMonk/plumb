import { useId } from "react";

// The same shapes as resources/brand, drawn inline so the name follows the theme.
const MARK = "M183 320H374A137 137 0 0 1 374 594H296C270 594 256 603 243 616L173 686V588C173 562 194 537 240 535V489Q240 483 246 483H272Q278 483 278 489V535H299V458Q299 452 305 452H331Q337 452 337 458V535H358V425Q358 419 364 419H390Q396 419 396 425V531A77 78 0 0 0 451 457A77 78 0 0 0 374 379H326C290 379 254 394 231 417L173 475V330Q173 320 183 320Z";
const NAME = "M578 472A82 82 0 1 1 617 542V602H578ZM659.5 428.5A43.5 43.5 0 1 0 659.5 515.5A43.5 43.5 0 1 0 659.5 428.5ZM755 334H794V552H755ZM815 393H854V484A33 33 0 0 0 920 484V393H959V483A72 72 0 0 1 815 483ZM977 552V459A69 69 0 0 1 1096 410A69 69 0 0 1 1214 459V552H1175V458A29.5 29.5 0 0 0 1116 458V552H1077V458A30 30 0 0 0 1017 458V552ZM1232 334H1271V402A82 82 0 1 1 1232 472ZM1313 428.5A43.5 43.5 0 1 0 1313 515.5A43.5 43.5 0 1 0 1313 428.5Z";

export function Logo({ markOnly = false, className }: { markOnly?: boolean; className?: string }) {
  const gradient = useId();
  return (
    <svg role="img" aria-label="Plumb" viewBox={markOnly ? "151 312 382 382" : "165 312 1238 382"} className={className}>
      <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="173" y1="686" x2="551" y2="573">
        <stop stopColor="#2345fc" />
        <stop offset="1" stopColor="#592bf2" />
      </linearGradient>
      <path fill={`url(#${gradient})`} d={MARK} />
      {markOnly ? null : <path fill="currentColor" fillRule="evenodd" d={NAME} />}
    </svg>
  );
}
