import { BRAND } from "@/lib/site";

// A tooth outline in a 100 × 120 box, for the dental chart and decoration.
export const TOOTH_PATH =
  "M16 30 C16 16 24 10 36 12 C43 13 46 19 50 19 C54 19 57 13 64 12 C76 10 84 16 84 30 C87 46 80 62 74 80 C71 92 69 105 65 109 C62 112 59 108 58 102 C57 92 56 82 55 76 C54 70 46 70 45 76 C44 82 43 92 42 102 C41 108 38 112 35 109 C31 105 29 92 26 80 C20 62 13 46 16 30 Z";

// The brand mark: the X with the tooth over it, cut from the logo
// (client/mobile/assets/make-icons.py writes public/mark*.png).
export function BrandMark({ className = "size-5", white = false }) {
  return <img src={white ? "/mark-white.png" : "/mark.png"} alt="" className={className} aria-hidden="true" />;
}

// The full logo. The dark wordmark on light pages, the white one in dark mode.
export function BrandLogo({ className = "h-12" }) {
  return (
    <span className="flex items-center">
      <img src="/logo.png" alt={BRAND} width={1838} height={710} className={`w-auto dark:hidden ${className}`} />
      <img src="/logo-light.png" alt={BRAND} width={1838} height={710} className={`hidden w-auto dark:block ${className}`} />
    </span>
  );
}
