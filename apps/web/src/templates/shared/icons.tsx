import type React from 'react';
import Image from 'next/image';
import { sanitizeUrl, waMeLink } from '@ebda/shared';
import type { StoreContact, StoreSocials } from '../types';

// ---------------------------------------------------------------------------
// Placeholder image icon (used as fallback when a product/category has no image)
// ---------------------------------------------------------------------------

/** SVG path for the placeholder image icon (landscape photo outline). */
const PLACEHOLDER_IMAGE_PATH =
  'M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z';

interface PlaceholderImageIconProps {
  className?: string;
  /** Stroke width of the icon lines. Defaults to 1. */
  strokeWidth?: number;
}

/**
 * Placeholder image icon displayed when a product or category has no image.
 * Renders an outlined landscape-photo SVG that matches the original inline
 * icons across all templates.
 */
export function PlaceholderImageIcon({
  className = 'w-16 h-16',
  strokeWidth = 1,
}: PlaceholderImageIconProps) {
  return (
    <svg
      className={className}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={strokeWidth}
        d={PLACEHOLDER_IMAGE_PATH}
      />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// No-products icon (cube/box outline used in empty ProductGrid states)
// ---------------------------------------------------------------------------

interface NoProductsIconProps {
  className?: string;
}

/**
 * Cube/box icon shown when a product grid is empty.
 */
export function NoProductsIcon({ className = 'w-12 h-12' }: NoProductsIconProps) {
  return (
    <svg
      className={className}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.5}
        d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"
      />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Arrow icon with RTL rotation
// ---------------------------------------------------------------------------

interface ArrowIconProps {
  className?: string;
  isRtl?: boolean;
}

/**
 * Right-pointing arrow that rotates 180 degrees when `isRtl` is true.
 */
export function ArrowIcon({ className = 'w-5 h-5', isRtl = false }: ArrowIconProps) {
  return (
    <svg
      className={className}
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={isRtl ? { transform: 'rotate(180deg)' } : undefined}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M17 8l4 4m0 0l-4 4m4-4H3"
      />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Social icon SVG paths
// ---------------------------------------------------------------------------

// Brand-correct social icon SVG paths sourced from Simple Icons
// (https://simpleicons.org). Paths are reproduced verbatim — color is left to
// the rendering parent so each pack can tint icons to match its palette.

export const INSTAGRAM_PATH =
  'M12 0C8.74 0 8.333.015 7.053.072 5.775.132 4.905.333 4.14.63c-.789.306-1.459.717-2.126 1.384S.935 3.35.63 4.14C.333 4.905.131 5.775.072 7.053.012 8.333 0 8.74 0 12s.015 3.667.072 4.947c.06 1.277.261 2.148.558 2.913.306.788.717 1.459 1.384 2.126.667.666 1.336 1.079 2.126 1.384.766.296 1.636.499 2.913.558C8.333 23.988 8.74 24 12 24s3.667-.015 4.947-.072c1.277-.06 2.148-.262 2.913-.558.788-.306 1.459-.718 2.126-1.384.666-.667 1.079-1.335 1.384-2.126.296-.765.499-1.636.558-2.913.06-1.28.072-1.687.072-4.947s-.015-3.667-.072-4.947c-.06-1.277-.262-2.149-.558-2.913-.306-.789-.718-1.459-1.384-2.126C21.319 1.347 20.651.935 19.86.63c-.765-.297-1.636-.499-2.913-.558C15.667.012 15.26 0 12 0zm0 2.16c3.203 0 3.585.016 4.85.071 1.17.055 1.805.249 2.227.415.562.217.96.477 1.382.896.419.42.679.819.896 1.381.164.422.36 1.057.413 2.227.057 1.266.07 1.646.07 4.85s-.015 3.585-.074 4.85c-.061 1.17-.256 1.805-.421 2.227-.224.562-.479.96-.899 1.382-.419.419-.824.679-1.38.896-.42.164-1.065.36-2.235.413-1.274.057-1.649.07-4.859.07-3.211 0-3.586-.015-4.859-.074-1.171-.061-1.816-.256-2.236-.421-.569-.224-.96-.479-1.379-.899-.421-.419-.69-.824-.9-1.38-.165-.42-.359-1.065-.42-2.235-.045-1.26-.061-1.649-.061-4.844 0-3.196.016-3.586.061-4.861.061-1.17.255-1.814.42-2.234.21-.57.479-.96.9-1.381.419-.419.81-.689 1.379-.898.42-.166 1.051-.361 2.221-.421 1.275-.045 1.65-.06 4.859-.06l.045.03zm0 3.678c-3.405 0-6.162 2.76-6.162 6.162 0 3.405 2.76 6.162 6.162 6.162 3.405 0 6.162-2.76 6.162-6.162 0-3.405-2.76-6.162-6.162-6.162zM12 16c-2.21 0-4-1.79-4-4s1.79-4 4-4 4 1.79 4 4-1.79 4-4 4zm7.846-10.405c0 .795-.646 1.44-1.44 1.44-.795 0-1.44-.646-1.44-1.44 0-.794.646-1.439 1.44-1.439.793-.001 1.44.645 1.44 1.439z';

export const FACEBOOK_PATH =
  'M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z';

export const TWITTER_PATH =
  'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z';

export const TIKTOK_PATH =
  'M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64 2.93 2.93 0 0 1 .88.13V9.4a6.84 6.84 0 0 0-1-.05A6.33 6.33 0 0 0 5.8 20.1a6.34 6.34 0 0 0 10.86-4.43v-7a8.16 8.16 0 0 0 4.77 1.52v-3.4a4.85 4.85 0 0 1-1.84-.1z';

export const YOUTUBE_PATH =
  'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z';

export const SNAPCHAT_PATH =
  'M12.166.13c.302 0 .615.013.961.045 2.621.232 4.582 1.491 5.671 3.638.59 1.16.756 2.337.804 3.404.043.951.022 1.728-.022 2.532-.005.087-.027.453-.022.532.027.296.36.435.594.522.288.107.594.18.86.27.205.07.524.18.768.367.43.32.483.78.227 1.214-.36.586-1.01 1.038-1.95 1.347-.094.026-.234.05-.42.094-.115.027-.526.106-.66.36-.07.135-.04.32.014.474.043.117.13.31.31.62.27.45.6.84.99 1.16.4.32.83.58 1.29.79.4.18.83.31 1.27.4.13.03.27.06.4.08.2.04.25.16.25.27 0 .15-.13.29-.42.4-.21.08-.45.15-.66.21-.4.1-.81.18-1.22.24-.4.06-.81.1-1.22.13-.4.03-.81.04-1.21.04-.4 0-.82-.01-1.22-.04-.41-.03-.82-.07-1.22-.13-.41-.06-.82-.14-1.22-.24-.21-.06-.45-.13-.66-.21-.29-.11-.42-.25-.42-.4 0-.11.05-.23.25-.27.13-.02.27-.05.4-.08.44-.09.87-.22 1.27-.4.46-.21.89-.47 1.29-.79.39-.32.72-.71.99-1.16.18-.31.27-.5.31-.62.05-.15.08-.34.01-.47-.13-.26-.54-.34-.66-.36-.18-.04-.32-.07-.42-.09-.94-.31-1.59-.76-1.95-1.35-.26-.43-.2-.89.23-1.21.24-.18.56-.3.76-.37.27-.09.57-.16.86-.27.23-.09.57-.23.59-.52.01-.08-.02-.45-.02-.53-.04-.81-.06-1.59-.02-2.54.05-1.07.21-2.24.81-3.4 1.09-2.15 3.05-3.4 5.67-3.64.35-.03.66-.05.96-.05z';

export const WHATSAPP_PATH =
  'M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z';

export const LINKEDIN_PATH =
  'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z';

export const PINTEREST_PATH =
  'M12.017.001C5.396.001.001 5.392.001 12.012c0 5.083 3.156 9.421 7.617 11.176-.105-.949-.199-2.403.041-3.439.219-.937 1.406-5.957 1.406-5.957s-.359-.72-.359-1.781c0-1.663.967-2.911 2.168-2.911 1.024 0 1.518.769 1.518 1.688 0 1.029-.653 2.567-.992 3.992-.285 1.193.6 2.165 1.775 2.165 2.128 0 3.768-2.245 3.768-5.487 0-2.861-2.063-4.869-5.008-4.869-3.41 0-5.409 2.562-5.409 5.199 0 1.033.394 2.143.889 2.741.099.12.112.225.085.345-.09.375-.293 1.199-.334 1.363-.053.225-.172.271-.401.165-1.495-.69-2.433-2.878-2.433-4.646 0-3.776 2.748-7.252 7.92-7.252 4.158 0 7.392 2.967 7.392 6.923 0 4.135-2.607 7.462-6.233 7.462-1.214 0-2.354-.629-2.758-1.379l-.749 2.848c-.269 1.045-1.004 2.352-1.498 3.146 1.123.345 2.306.535 3.55.535 6.607 0 11.985-5.365 11.985-11.987C23.97 5.39 18.592.001 12.017.001z';

export const TELEGRAM_PATH =
  'M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.479.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z';

// ---------------------------------------------------------------------------
// Brand-color SVG components (used by footer + floating widget)
// ---------------------------------------------------------------------------

// These icons are reused in two places: the storefront footer (`w-4 h-4`
// tile) and the floating widget (full-bleed inside `h-12 w-12` buttons).
// Both contexts want the official brand colors — Instagram gradient, WhatsApp
// green — so the SVGs embed their own bg + glyph fill. `currentColor` is
// NOT honored for these (the brand colors ARE the icon's identity); the
// floating widget therefore renders them edge-to-edge and suppresses the
// per-button bgColor merchant override for whatsapp/instagram kinds.

export function InstagramBrandIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="2" y="2" width="28" height="28" rx="6" fill="url(#ig_paint0)" />
      <rect x="2" y="2" width="28" height="28" rx="6" fill="url(#ig_paint1)" />
      <rect x="2" y="2" width="28" height="28" rx="6" fill="url(#ig_paint2)" />
      <path
        d="M23 10.5C23 11.3284 22.3284 12 21.5 12C20.6716 12 20 11.3284 20 10.5C20 9.67157 20.6716 9 21.5 9C22.3284 9 23 9.67157 23 10.5Z"
        fill="white"
      />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M16 21C18.7614 21 21 18.7614 21 16C21 13.2386 18.7614 11 16 11C13.2386 11 11 13.2386 11 16C11 18.7614 13.2386 21 16 21ZM16 19C17.6569 19 19 17.6569 19 16C19 14.3431 17.6569 13 16 13C14.3431 13 13 14.3431 13 16C13 17.6569 14.3431 19 16 19Z"
        fill="white"
      />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M6 15.6C6 12.2397 6 10.5595 6.65396 9.27606C7.2292 8.14708 8.14708 7.2292 9.27606 6.65396C10.5595 6 12.2397 6 15.6 6H16.4C19.7603 6 21.4405 6 22.7239 6.65396C23.8529 7.2292 24.7708 8.14708 25.346 9.27606C26 10.5595 26 12.2397 26 15.6V16.4C26 19.7603 26 21.4405 25.346 22.7239C24.7708 23.8529 23.8529 24.7708 22.7239 25.346C21.4405 26 19.7603 26 16.4 26H15.6C12.2397 26 10.5595 26 9.27606 25.346C8.14708 24.7708 7.2292 23.8529 6.65396 22.7239C6 21.4405 6 19.7603 6 16.4V15.6ZM15.6 8H16.4C18.1132 8 19.2777 8.00156 20.1779 8.0751C21.0548 8.14674 21.5032 8.27659 21.816 8.43597C22.5686 8.81947 23.1805 9.43139 23.564 10.184C23.7234 10.4968 23.8533 10.9452 23.9249 11.8221C23.9984 12.7223 24 13.8868 24 15.6V16.4C24 18.1132 23.9984 19.2777 23.9249 20.1779C23.8533 21.0548 23.7234 21.5032 23.564 21.816C23.1805 22.5686 22.5686 23.1805 21.816 23.564C21.5032 23.7234 21.0548 23.8533 20.1779 23.9249C19.2777 23.9984 18.1132 24 16.4 24H15.6C13.8868 24 12.7223 23.9984 11.8221 23.9249C10.9452 23.8533 10.4968 23.7234 10.184 23.564C9.43139 23.1805 8.81947 22.5686 8.43597 21.816C8.27659 21.5032 8.14674 21.0548 8.0751 20.1779C8.00156 19.2777 8 18.1132 8 16.4V15.6C8 13.8868 8.00156 12.7223 8.0751 11.8221C8.14674 10.9452 8.27659 10.4968 8.43597 10.184C8.81947 9.43139 9.43139 8.81947 10.184 8.43597C10.4968 8.27659 10.9452 8.14674 11.8221 8.0751C12.7223 8.00156 13.8868 8 15.6 8Z"
        fill="white"
      />
      <defs>
        <radialGradient
          id="ig_paint0"
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(12 23) rotate(-55.3758) scale(25.5196)"
        >
          <stop stopColor="#B13589" />
          <stop offset="0.79309" stopColor="#C62F94" />
          <stop offset="1" stopColor="#8A3AC8" />
        </radialGradient>
        <radialGradient
          id="ig_paint1"
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(11 31) rotate(-65.1363) scale(22.5942)"
        >
          <stop stopColor="#E0E8B7" />
          <stop offset="0.444662" stopColor="#FB8A2E" />
          <stop offset="0.71474" stopColor="#E2425C" />
          <stop offset="1" stopColor="#E2425C" stopOpacity="0" />
        </radialGradient>
        <radialGradient
          id="ig_paint2"
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(0.500002 3) rotate(-8.1301) scale(38.8909 8.31836)"
        >
          <stop offset="0.156701" stopColor="#406ADC" />
          <stop offset="0.467799" stopColor="#6A45BE" />
          <stop offset="1" stopColor="#6A45BE" stopOpacity="0" />
        </radialGradient>
      </defs>
    </svg>
  );
}

export function WhatsappBrandIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 1024 1024"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id="wa_bg"
          gradientUnits="userSpaceOnUse"
          x1="512.001"
          y1=".978"
          x2="512.001"
          y2="1025.023"
        >
          <stop offset="0" stopColor="#61fd7d" />
          <stop offset="1" stopColor="#2bb826" />
        </linearGradient>
      </defs>
      <path
        d="M1023.941 765.153c0 5.606-.171 17.766-.508 27.159-.824 22.982-2.646 52.639-5.401 66.151-4.141 20.306-10.392 39.472-18.542 55.425-9.643 18.871-21.943 35.775-36.559 50.364-14.584 14.56-31.472 26.812-50.315 36.416-16.036 8.172-35.322 14.426-55.744 18.549-13.378 2.701-42.812 4.488-65.648 5.3-9.402.336-21.564.505-27.15.505l-504.226-.081c-5.607 0-17.765-.172-27.158-.509-22.983-.824-52.639-2.646-66.152-5.4-20.306-4.142-39.473-10.392-55.425-18.542-18.872-9.644-35.775-21.944-50.364-36.56-14.56-14.584-26.812-31.471-36.415-50.314-8.174-16.037-14.428-35.323-18.551-55.744-2.7-13.378-4.487-42.812-5.3-65.649-.334-9.401-.503-21.563-.503-27.148l.08-504.228c0-5.607.171-17.766.508-27.159.825-22.983 2.646-52.639 5.401-66.151 4.141-20.306 10.391-39.473 18.542-55.426C34.154 93.24 46.455 76.336 61.07 61.747c14.584-14.559 31.472-26.812 50.315-36.416 16.037-8.172 35.324-14.426 55.745-18.549 13.377-2.701 42.812-4.488 65.648-5.3 9.402-.335 21.565-.504 27.149-.504l504.227.081c5.608 0 17.766.171 27.159.508 22.983.825 52.638 2.646 66.152 5.401 20.305 4.141 39.472 10.391 55.425 18.542 18.871 9.643 35.774 21.944 50.363 36.559 14.559 14.584 26.812 31.471 36.415 50.315 8.174 16.037 14.428 35.323 18.551 55.744 2.7 13.378 4.486 42.812 5.3 65.649.335 9.402.504 21.564.504 27.15l-.082 504.226z"
        fill="url(#wa_bg)"
      />
      <path
        fill="#FFF"
        d="M783.302 243.246c-69.329-69.387-161.529-107.619-259.763-107.658-202.402 0-367.133 164.668-367.214 367.072-.026 64.699 16.883 127.854 49.017 183.522l-52.096 190.229 194.665-51.047c53.636 29.244 114.022 44.656 175.482 44.682h.151c202.382 0 367.128-164.688 367.21-367.094.039-98.087-38.121-190.319-107.452-259.706zM523.544 808.047h-.125c-54.767-.021-108.483-14.729-155.344-42.529l-11.146-6.612-115.517 30.293 30.834-112.592-7.259-11.544c-30.552-48.579-46.688-104.729-46.664-162.379.066-168.229 136.985-305.096 305.339-305.096 81.521.031 158.154 31.811 215.779 89.482s89.342 134.332 89.312 215.859c-.066 168.243-136.984 305.118-305.209 305.118zm167.415-228.515c-9.177-4.591-54.286-26.782-62.697-29.843-8.41-3.062-14.526-4.592-20.645 4.592-6.115 9.182-23.699 29.843-29.053 35.964-5.352 6.122-10.704 6.888-19.879 2.296-9.176-4.591-38.74-14.277-73.786-45.526-27.275-24.319-45.691-54.359-51.043-63.543-5.352-9.183-.569-14.146 4.024-18.72 4.127-4.109 9.175-10.713 13.763-16.069 4.587-5.355 6.117-9.183 9.175-15.304 3.059-6.122 1.529-11.479-.765-16.07-2.293-4.591-20.644-49.739-28.29-68.104-7.447-17.886-15.013-15.466-20.645-15.747-5.346-.266-11.469-.322-17.585-.322s-16.057 2.295-24.467 11.478-32.113 31.374-32.113 76.521c0 45.147 32.877 88.764 37.465 94.885 4.588 6.122 64.699 98.771 156.741 138.502 21.892 9.45 38.982 15.094 52.308 19.322 21.98 6.979 41.982 5.995 57.793 3.634 17.628-2.633 54.284-22.189 61.932-43.615 7.646-21.427 7.646-39.791 5.352-43.617-2.294-3.826-8.41-6.122-17.585-10.714z"
      />
    </svg>
  );
}

// Glyph-only variants — the white inner mark of the brand icons, with NO
// background, ready to sit on a brand-colored button. Used by the
// FloatingWidget where the BUTTON's bg paints the brand color (solid
// circle) and the icon paints only the glyph on top. The footer uses the
// full-bleed brand icons above (gradient + glyph baked together) because
// it has no per-icon button bg to coordinate with.
export function WhatsappGlyphIcon({
  className,
  fill = '#FFF',
}: {
  className?: string;
  /** White on the green wa.me buttons; `currentColor` in text (the footer line). */
  fill?: string;
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 1024 1024"
      xmlns="http://www.w3.org/2000/svg"
      fill={fill}
      aria-hidden="true"
    >
      <path d="M783.302 243.246c-69.329-69.387-161.529-107.619-259.763-107.658-202.402 0-367.133 164.668-367.214 367.072-.026 64.699 16.883 127.854 49.017 183.522l-52.096 190.229 194.665-51.047c53.636 29.244 114.022 44.656 175.482 44.682h.151c202.382 0 367.128-164.688 367.21-367.094.039-98.087-38.121-190.319-107.452-259.706zM523.544 808.047h-.125c-54.767-.021-108.483-14.729-155.344-42.529l-11.146-6.612-115.517 30.293 30.834-112.592-7.259-11.544c-30.552-48.579-46.688-104.729-46.664-162.379.066-168.229 136.985-305.096 305.339-305.096 81.521.031 158.154 31.811 215.779 89.482s89.342 134.332 89.312 215.859c-.066 168.243-136.984 305.118-305.209 305.118zm167.415-228.515c-9.177-4.591-54.286-26.782-62.697-29.843-8.41-3.062-14.526-4.592-20.645 4.592-6.115 9.182-23.699 29.843-29.053 35.964-5.352 6.122-10.704 6.888-19.879 2.296-9.176-4.591-38.74-14.277-73.786-45.526-27.275-24.319-45.691-54.359-51.043-63.543-5.352-9.183-.569-14.146 4.024-18.72 4.127-4.109 9.175-10.713 13.763-16.069 4.587-5.355 6.117-9.183 9.175-15.304 3.059-6.122 1.529-11.479-.765-16.07-2.293-4.591-20.644-49.739-28.29-68.104-7.447-17.886-15.013-15.466-20.645-15.747-5.346-.266-11.469-.322-17.585-.322s-16.057 2.295-24.467 11.478-32.113 31.374-32.113 76.521c0 45.147 32.877 88.764 37.465 94.885 4.588 6.122 64.699 98.771 156.741 138.502 21.892 9.45 38.982 15.094 52.308 19.322 21.98 6.979 41.982 5.995 57.793 3.634 17.628-2.633 54.284-22.189 61.932-43.615 7.646-21.427 7.646-39.791 5.352-43.617-2.294-3.826-8.41-6.122-17.585-10.714z" />
    </svg>
  );
}

export function InstagramGlyphIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 32 32"
      fill="#FFF"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path d="M23 10.5C23 11.3284 22.3284 12 21.5 12C20.6716 12 20 11.3284 20 10.5C20 9.67157 20.6716 9 21.5 9C22.3284 9 23 9.67157 23 10.5Z" />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M16 21C18.7614 21 21 18.7614 21 16C21 13.2386 18.7614 11 16 11C13.2386 11 11 13.2386 11 16C11 18.7614 13.2386 21 16 21ZM16 19C17.6569 19 19 17.6569 19 16C19 14.3431 17.6569 13 16 13C14.3431 13 13 14.3431 13 16C13 17.6569 14.3431 19 16 19Z"
      />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M6 15.6C6 12.2397 6 10.5595 6.65396 9.27606C7.2292 8.14708 8.14708 7.2292 9.27606 6.65396C10.5595 6 12.2397 6 15.6 6H16.4C19.7603 6 21.4405 6 22.7239 6.65396C23.8529 7.2292 24.7708 8.14708 25.346 9.27606C26 10.5595 26 12.2397 26 15.6V16.4C26 19.7603 26 21.4405 25.346 22.7239C24.7708 23.8529 23.8529 24.7708 22.7239 25.346C21.4405 26 19.7603 26 16.4 26H15.6C12.2397 26 10.5595 26 9.27606 25.346C8.14708 24.7708 7.2292 23.8529 6.65396 22.7239C6 21.4405 6 19.7603 6 16.4V15.6ZM15.6 8H16.4C18.1132 8 19.2777 8.00156 20.1779 8.0751C21.0548 8.14674 21.5032 8.27659 21.816 8.43597C22.5686 8.81947 23.1805 9.43139 23.564 10.184C23.7234 10.4968 23.8533 10.9452 23.9249 11.8221C23.9984 12.7223 24 13.8868 24 15.6V16.4C24 18.1132 23.9984 19.2777 23.9249 20.1779C23.8533 21.0548 23.7234 21.5032 23.564 21.816C23.1805 22.5686 22.5686 23.1805 21.816 23.564C21.5032 23.7234 21.0548 23.8533 20.1779 23.9249C19.2777 23.9984 18.1132 24 16.4 24H15.6C13.8868 24 12.7223 23.9984 11.8221 23.9249C10.9452 23.8533 10.4968 23.7234 10.184 23.564C9.43139 23.1805 8.81947 22.5686 8.43597 21.816C8.27659 21.5032 8.14674 21.0548 8.0751 20.1779C8.00156 19.2777 8 18.1132 8 16.4V15.6C8 13.8868 8.00156 12.7223 8.0751 11.8221C8.14674 10.9452 8.27659 10.4968 8.43597 10.184C8.81947 9.43139 9.43139 8.81947 10.184 8.43597C10.4968 8.27659 10.9452 8.14674 11.8221 8.0751C12.7223 8.00156 13.8868 8 15.6 8Z"
      />
    </svg>
  );
}

// Volume icons — used by the FloatingWidget music kind. Stroke is
// `currentColor` so the merchant's iconColor flows through. Two states:
// max = currently playing, muted = paused/idle.
export function VolumeMaxIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M16.0004 9.00009C16.6281 9.83575 17 10.8745 17 12.0001C17 13.1257 16.6281 14.1644 16.0004 15.0001M18 5.29177C19.8412 6.93973 21 9.33459 21 12.0001C21 14.6656 19.8412 17.0604 18 18.7084M4.6 9.00009H5.5012C6.05213 9.00009 6.32759 9.00009 6.58285 8.93141C6.80903 8.87056 7.02275 8.77046 7.21429 8.63566C7.43047 8.48353 7.60681 8.27191 7.95951 7.84868L10.5854 4.69758C11.0211 4.17476 11.2389 3.91335 11.4292 3.88614C11.594 3.86258 11.7597 3.92258 11.8712 4.04617C12 4.18889 12 4.52917 12 5.20973V18.7904C12 19.471 12 19.8113 11.8712 19.954C11.7597 20.0776 11.594 20.1376 11.4292 20.114C11.239 20.0868 11.0211 19.8254 10.5854 19.3026L7.95951 16.1515C7.60681 15.7283 7.43047 15.5166 7.21429 15.3645C7.02275 15.2297 6.80903 15.1296 6.58285 15.0688C6.32759 15.0001 6.05213 15.0001 5.5012 15.0001H4.6C4.03995 15.0001 3.75992 15.0001 3.54601 14.8911C3.35785 14.7952 3.20487 14.6422 3.10899 14.4541C3 14.2402 3 13.9601 3 13.4001V10.6001C3 10.04 3 9.76001 3.10899 9.54609C3.20487 9.35793 3.35785 9.20495 3.54601 9.10908C3.75992 9.00009 4.03995 9.00009 4.6 9.00009Z"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function VolumeMutedIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M16 9.50009L21 14.5001M21 9.50009L16 14.5001M4.6 9.00009H5.5012C6.05213 9.00009 6.32759 9.00009 6.58285 8.93141C6.80903 8.87056 7.02275 8.77046 7.21429 8.63566C7.43047 8.48353 7.60681 8.27191 7.95951 7.84868L10.5854 4.69758C11.0211 4.17476 11.2389 3.91335 11.4292 3.88614C11.594 3.86258 11.7597 3.92258 11.8712 4.04617C12 4.18889 12 4.52917 12 5.20973V18.7904C12 19.471 12 19.8113 11.8712 19.954C11.7597 20.0776 11.594 20.1376 11.4292 20.114C11.239 20.0868 11.0211 19.8254 10.5854 19.3026L7.95951 16.1515C7.60681 15.7283 7.43047 15.5166 7.21429 15.3645C7.02275 15.2297 6.80903 15.1296 6.58285 15.0688C6.32759 15.0001 6.05213 15.0001 5.5012 15.0001H4.6C4.03995 15.0001 3.75992 15.0001 3.54601 14.8911C3.35785 14.7952 3.20487 14.6422 3.10899 14.4541C3 14.2402 3 13.9601 3 13.4001V10.6001C3 10.04 3 9.76001 3.10899 9.54609C3.20487 9.35793 3.35785 9.20495 3.54601 9.10908C3.75992 9.00009 4.03995 9.00009 4.6 9.00009Z"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Social links builder
// ---------------------------------------------------------------------------

/** A social link entry with its key, SVG path, and URL. */
export interface SocialLinkEntry {
  key: string;
  icon: string;
  url: string;
  /**
   * When set, renders this branded SVG component INSTEAD of the path-style
   * icon. Used for whatsapp + instagram so the storefront footer shows the
   * official brand colors (green WhatsApp tile / Instagram gradient) instead
   * of a monochrome glyph. Footer renderers must check this field first.
   */
  BrandIcon?: React.ComponentType<{ className?: string }>;
}

/**
 * Full-color brand PNG icons for whatsapp / tiktok / instagram.
 * Each file is a 512×512 image that already includes the colored
 * circle/background, so no additional wrapper bg is needed.
 */
const BRAND_PNG_ICONS: Record<string, string> = {
  whatsapp: '/social-icons/whatsapp.png',
  tiktok: '/social-icons/tiktok.png',
  instagram: '/social-icons/instagram.png',
};

/**
 * Official hex brand colors keyed by platform. Used when
 * `originalColors` is true on SocialGlyph so the merchant can opt into
 * showing each icon in its recognizable brand hue instead of the footer's
 * inherited text color. Sourced from each platform's brand guidelines.
 */
const BRAND_COLORS: Record<string, string> = {
  instagram: '#E4405F',
  whatsapp: '#25D366',
  facebook: '#1877F2',
  twitter: '#000000',
  tiktok: '#000000',
  youtube: '#FF0000',
  snapchat: '#FFFC00',
  telegram: '#26A5E4',
  linkedin: '#0A66C2',
  pinterest: '#BD081C',
};

/**
 * Render a social link's icon — branded SVG (instagram/whatsapp) or the
 * default monochrome path glyph. Each footer theme uses this so the brand
 * colors land consistently without duplicating the if/else across themes.
 *
 * `className` controls size on the path-glyph branch; the brand-icon branch
 * uses the same class so all glyphs render at one size in the row.
 *
 * `originalColors` — when true, renders the icon in its official platform
 * brand color (see BRAND_COLORS). When false/unset, falls back to the
 * monochrome `currentColor` path that inherits the footer's text color.
 */
export function SocialGlyph({
  entry,
  className = 'w-4 h-4',
  originalColors = false,
}: {
  entry: SocialLinkEntry;
  className?: string;
  /** Render in the platform's official brand color instead of currentColor. */
  originalColors?: boolean;
}) {
  // 2026-05-21 — every footer icon renders as the single-path monochrome
  // glyph from Simple Icons. Previously WhatsApp + Instagram used their
  // branded SVG components (gradient + glyph on a rounded square bg),
  // which read as a "white frame" around them since the other socials
  // (Facebook / TikTok / etc) are just paths with no bg. Ahmad's directive:
  // "social logos in footer must have same size without the white frame".
  // Brand identity is preserved in the FloatingWidget context (different
  // code path via KindIcon) — only the footer surface goes monochrome.
  //
  // 2026-06-24 — added `originalColors` opt-in: when the merchant enables
  // `footerSocialOriginalColor` on their theme, each glyph is filled with
  // its platform's registered brand color instead of inheriting the footer
  // text color. BrandIcon components (instagram/whatsapp full-color SVGs)
  // are rendered when available; all others use the BRAND_COLORS hex map.
  if (originalColors) {
    // For whatsapp / tiktok / instagram use the new full-color brand PNG
    // artwork (512×512 circle marks that include their own bg). The PNG src
    // is static so `unoptimized` skips Next.js image processing — keeps
    // the bundle small and avoids extra Vercel image credits.
    const pngSrc = BRAND_PNG_ICONS[entry.key];
    if (pngSrc) {
      // `object-contain` ensures the square PNG asset fills the icon box
      // without distortion regardless of caller-supplied className dimensions.
      return (
        <Image
          src={pngSrc}
          alt=""
          width={24}
          height={24}
          className={`${className} object-contain`}
          unoptimized
        />
      );
    }
    if (entry.BrandIcon) {
      return <entry.BrandIcon className={className} />;
    }
    const fill = BRAND_COLORS[entry.key] ?? 'currentColor';
    return (
      <svg className={className} fill={fill} viewBox="0 0 24 24" aria-hidden="true">
        <path d={entry.icon} />
      </svg>
    );
  }
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path d={entry.icon} />
    </svg>
  );
}

/**
 * Build a filtered array of social link entries from a `StoreSocials` object.
 * Only entries that have a non-empty URL are included.
 *
 * The WhatsApp display number is canonical on `contact.whatsapp` (the store
 * column edited in /contact). It's the single source — the merchant's contact
 * phone doubles as a chat link via wa.me (we strip non-digits so saved phone
 * numbers with formatting characters (+, spaces, dashes) still produce a valid
 * URL). A legacy `socials.whatsapp` value (from before /social stopped writing
 * it — see 2026-06-09 overlap audit #8) is honored only as a fallback for old
 * rows that have no contact number.
 */
export function getSocialLinks(
  socials: StoreSocials,
  contact?: Pick<StoreContact, 'whatsapp'>,
  order?: string[]
): SocialLinkEntry[] {
  const contactWhatsapp = contact?.whatsapp?.trim();
  const whatsappUrl = contactWhatsapp
    ? // The same link as the labelled line: a local 01x number becomes 201x (wa.me needs the country code).
      (waMeLink(contactWhatsapp) ?? `https://wa.me/${contactWhatsapp.replace(/\D/g, '')}`)
    : socials.whatsapp || undefined;
  const candidates: Array<{
    key: string;
    icon: string;
    url: string | undefined;
    BrandIcon?: React.ComponentType<{ className?: string }>;
  }> = [
    {
      key: 'instagram',
      icon: INSTAGRAM_PATH,
      url: socials.instagram,
      BrandIcon: InstagramBrandIcon,
    },
    { key: 'facebook', icon: FACEBOOK_PATH, url: socials.facebook },
    { key: 'twitter', icon: TWITTER_PATH, url: socials.twitter },
    { key: 'tiktok', icon: TIKTOK_PATH, url: socials.tiktok },
    { key: 'youtube', icon: YOUTUBE_PATH, url: socials.youtube },
    { key: 'snapchat', icon: SNAPCHAT_PATH, url: socials.snapchat },
    { key: 'whatsapp', icon: WHATSAPP_PATH, url: whatsappUrl, BrandIcon: WhatsappBrandIcon },
    { key: 'linkedin', icon: LINKEDIN_PATH, url: socials.linkedin },
    { key: 'pinterest', icon: PINTEREST_PATH, url: socials.pinterest },
    { key: 'telegram', icon: TELEGRAM_PATH, url: socials.telegram },
  ];
  // Defence-in-depth: even if a `javascript:` URL somehow slipped into the
  // DB before the server-side `safeOptionalUrl` guard was deployed, sanitize
  // at render time. `sanitizeUrl` returns '#' for unsafe values; we drop
  // those so the footer never shows a dead '#' link for a legitimate social URL
  // that was simply not set.
  const filtered = candidates
    .filter((s): s is typeof s & { url: string } => !!s.url)
    .map(s => ({ ...s, url: sanitizeUrl(s.url, '') }))
    .filter((s): s is SocialLinkEntry => !!s.url);

  if (!order || order.length === 0) return filtered;

  // Stable sort: entries whose key appears in `order` come first in that
  // sequence; entries not listed retain their relative position (Infinity
  // fallback keeps them after all ordered entries, in their original order).
  const rankMap = new Map(order.map((key, i) => [key, i]));
  return [...filtered].sort(
    (a, b) => (rankMap.get(a.key) ?? Infinity) - (rankMap.get(b.key) ?? Infinity)
  );
}

/**
 * Stepper signs (taste re-audit P2-11): drawn, so minus and plus share one stroke weight in every
 * face (Noto Sans Arabic draws U+2212 at hyphen weight beside a full "+").
 */
export function MinusIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path strokeLinecap="round" strokeWidth={1.75} d="M5 12h14" />
    </svg>
  );
}

export function PlusIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path strokeLinecap="round" strokeWidth={1.75} d="M12 5v14M5 12h14" />
    </svg>
  );
}
