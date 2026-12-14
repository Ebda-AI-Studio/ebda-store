/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}', '../../packages/ui/src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      // FLUID-SIZING-1: the admin type scale is fluid (foundation --ebda-fluid-text-*: clamp with rem bounds, min = the old fixed size).
      // text-xs stays 12px (counters/badges). Latin leading is a unitless ratio so it scales with the size; Arabic leading is in globals.css.
      fontSize: {
        sm: ['var(--ebda-fluid-text-ui)', { lineHeight: '1.43' }],
        base: ['var(--ebda-fluid-text-body)', { lineHeight: '1.5' }],
        lg: ['var(--ebda-fluid-text-title-sm)', { lineHeight: '1.56' }],
        xl: ['var(--ebda-fluid-text-title)', { lineHeight: '1.4' }],
        '2xl': ['var(--ebda-fluid-text-kpi)', { lineHeight: '1.33' }],
        '3xl': ['var(--ebda-fluid-text-display)', { lineHeight: '1.2' }],
      },
      colors: {
        // Ebda Brand Colors
        // Legacy utility namespace retained for inherited components; Ebda gold ramp.
        force: {
          50: '#faf7f1',
          100: '#f3ebdd',
          200: '#e7d6b9',
          300: '#d8bb8f',
          400: '#CBA873',
          500: '#B08D57',
          600: '#92703e',
          700: '#72552f',
          800: '#594329',
          900: '#463623',
          950: '#271d12',
        },
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        primary: {
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
          ink: 'hsl(var(--primary-ink))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
        },
        destructive: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
          ink: 'hsl(var(--destructive-ink))',
        },
        success: {
          DEFAULT: 'hsl(var(--success))',
          foreground: 'hsl(var(--success-foreground))',
          ink: 'hsl(var(--success-ink))',
        },
        warning: {
          DEFAULT: 'hsl(var(--warning))',
          foreground: 'hsl(var(--warning-foreground))',
          ink: 'hsl(var(--warning-ink))',
        },
        info: {
          DEFAULT: 'hsl(var(--info))',
          foreground: 'hsl(var(--info-foreground))',
          ink: 'hsl(var(--info-ink))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
          ink: 'hsl(var(--muted-ink))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
        },
        sidebar: {
          DEFAULT: 'hsl(var(--sidebar))',
          foreground: 'hsl(var(--sidebar-foreground))',
        },
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
      },
      keyframes: {
        shimmer: {
          '100%': { transform: 'translateX(100%)' },
        },
        'toast-slide-in': {
          from: { transform: 'translateX(100%)', opacity: '0' },
          to: { transform: 'translateX(0)', opacity: '1' },
        },
        'toast-progress': {
          from: { width: '100%' },
          to: { width: '0%' },
        },
      },
      animation: {
        shimmer: 'shimmer 1.5s infinite',
        'toast-in': 'toast-slide-in 0.3s ease-out',
      },
    },
  },
  plugins: [],
};
