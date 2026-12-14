# STORY-PLAYS-1: the home story plays by itself, one full screen per step

Ruling STORY-PLAYS-1 (Ahmad, 2026-12-08, about the ebda.app home section "متجرك بيتبني قدامك."; direction approved by him after the v1 recordings: "i like it apprrove the direction"). The scroll-driven story of STORE-IPHONE-1 and MKT-6 is replaced by one that plays by time: the Dahab store comes together in the phone in four steps (name, link and logo from the real setup; the products; colours and photos; the finished store with its notifications). Evidence: Ahmad saw an empty white phone at step 1 and notifications he did not like. The cause was the scroll stretch (about 116 to 160 px), so four steps passed in one or two wheel ticks.

What it means in code (apps/marketing `StoryPlay.tsx`, `Notice.tsx`, `app/story.css`):

- It plays while the phone is in view, stands still when it is not or the tab is in the background, waits for each next picture to be decoded, ends on step 4 and never repeats. Each step is a button: choosing one stops it there; the keyboard can choose.
- A screen that is not its turn is `visibility: hidden`, never a layer at 1%. Every step is a complete screen. No pin, no `--p`, no scroll maths; the section is as tall as its content.
- The server renders step 4: no JS, reduced motion and crawlers get the finished store.
- Notifications are the one foundation `.ebda-notice` look (NOTICE-ONE-LOOK-1) and only say what the owner's phone really gets. They come one after the other; the new one covers the old one, solid, no fade.

Cost if wrong: one component and one stylesheet go back; the pictures and copy stay.
