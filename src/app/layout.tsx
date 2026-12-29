import type { Metadata, Viewport } from "next";
import { fontVariables } from "./fonts";
import "./globals.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

// Social previews need full image addresses. BETTER_AUTH_URL is the same address,
// and is still readable at runtime when the image was built without the first.
const siteUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.BETTER_AUTH_URL;

export const metadata: Metadata = {
  metadataBase: siteUrl && URL.canParse(siteUrl) ? new URL(siteUrl) : undefined,
  title: "Envoy",
  description: "AI customer support with auto-replies and a human in the loop when it matters. Open source, self-hosted or managed.",
  openGraph: {
    title: "Envoy — Support that runs itself",
    description:
      "AI customer support with auto-replies and a human in the loop when it matters. Open source, self-hosted or managed.",
    siteName: "Envoy",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Envoy — Support that runs itself",
    description:
      "AI customer support with auto-replies and a human in the loop when it matters. Open source, self-hosted or managed.",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased" style={fontVariables}>
        {children}
      </body>
    </html>
  );
}
