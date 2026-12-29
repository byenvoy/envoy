import localFont from "next/font/local";

// The Google Fonts files, kept here so that a build never depends on Google.
// (Next.js can't read one form of its responses, which failed deploys at random.)
//
// Each family has a second file with accented and other extended Latin letters.
// Browsers only download it when the page contains a character in its range.
// next/font needs literal values, so the range is repeated.

const dmSans = localFont({
  src: [{ path: "./DMSans-latin.woff2", weight: "400 700" }],
});

const dmSansExt = localFont({
  src: [{ path: "./DMSans-latin-ext.woff2", weight: "400 700" }],
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
});

const instrumentSans = localFont({
  src: [{ path: "./InstrumentSans-latin.woff2", weight: "400 600" }],
});

const instrumentSansExt = localFont({
  src: [{ path: "./InstrumentSans-latin-ext.woff2", weight: "400 600" }],
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
});

const dmMono = localFont({
  src: [
    { path: "./DMMono-400-latin.woff2", weight: "400" },
    { path: "./DMMono-500-latin.woff2", weight: "500" },
  ],
});

const dmMonoExt = localFont({
  src: [
    { path: "./DMMono-400-latin-ext.woff2", weight: "400" },
    { path: "./DMMono-500-latin-ext.woff2", weight: "500" },
  ],
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
});

/** CSS variables for the font families, used by globals.css. */
export const fontVariables = {
  "--font-dm-sans": `${dmSansExt.style.fontFamily}, ${dmSans.style.fontFamily}`,
  "--font-instrument-sans": `${instrumentSansExt.style.fontFamily}, ${instrumentSans.style.fontFamily}`,
  "--font-dm-mono": `${dmMonoExt.style.fontFamily}, ${dmMono.style.fontFamily}`,
} as React.CSSProperties;
