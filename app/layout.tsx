import type { Metadata } from "next";
import { Cormorant_Garamond, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const uiMono = JetBrains_Mono({
  variable: "--font-ui-mono",
  subsets: ["latin"],
  display: "swap",
});

const uiDisplay = Cormorant_Garamond({
  variable: "--font-ui-display",
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "xuxuxu.com",
  description: "xuxuxu.com — minimal terminal index",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className={`${uiMono.variable} ${uiDisplay.variable} antialiased bg-[#06080a] text-slate-200`}>
        {children}
      </body>
    </html>
  );
}
