# Product

<!-- impeccable:product-schema 1 -->

Written by a delegated run without a user interview: facts come from the repo
and the brief. Items marked (inferred) are not confirmed yet.

## Platform

web

## Users

Twitch streamers, many of them IRL streamers who stream from a phone or a
bonding box while out. On the dashboard they set things up at a desk, then
check status from a phone. (inferred: share of desktop vs phone visits)

## Product Purpose

StreamWizard web app: the dashboard for Cloud OBS, IRL ingest (stream keys,
SRT/SRTLA, SRT passphrase), clips, VODs, analytics and overlays. Success: a
streamer gets their encoder app sending video in minutes, without support.

## Operating Context

Streamers copy values (server URL, stream key, passphrase) from this app into
another app: Larix, IRL Pro, Belabox, Moblin, IRLToolkit, OBS. The StreamWizard
Live app needs no key, only a login.

## Capabilities and Constraints

- Ingest: SRT on port 8888, SRTLA on port 5000, one URL pair for all keys.
- Stream keys: create, copy, send to Discord DM, rotate, delete.
- SRT passphrase per key: optional, 16 to 79 characters, no spaces, off by
  default; changing or removing it ends a running stream within about a minute.
- Keys and passphrases are secrets: never shown unmasked by default, never logged.

## Brand Commitments

The StreamWizard design system (Design System artifact) is binding: dark-first
with a working light theme, near-neutral and quiet, neutral primary button, one
accent (`color-three`) only for active/highlight, green/red only for good/bad.
Geist for text, Geist Mono only for keys, IDs, passphrases and URLs. Lucide icons,
shadcn components from `@repo/ui`. Copy in sentence case, short plain English,
no em dashes.

## Product Principles

- One thing per field: every value the streamer copies has its own label.
- Safe by default, but never block the streamer from streaming.
- Destructive or stream-ending actions ask first and say what ends.

## Accessibility & Inclusion

- Dyslexic users: few short lines, details behind a disclosure.
- Colour-blind users: state is always icon plus word, never colour alone.
- WCAG 2.2 AA contrast and keyboard access.
