import type React from "react";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { JetBrains_Mono, Schibsted_Grotesk } from "next/font/google";
import { AppShell } from "@/components/app-shell";
import { runtimeConfigScript } from "@/lib/runtime-config";
import "./globals.css";

const sans = Schibsted_Grotesk({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });

// Settings come from the environment at run time (ADR-032), so never prerender.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Mavio console",
  description: "Connect your AI agents to every tool through one endpoint.",
};

export default function RootLayout({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: runtimeConfigScript() }} />
      </head>
      <body className="font-sans antialiased">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
