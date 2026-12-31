---
layout: home

hero:
  name: Mediarr
  text: Self-hosted media management
  tagline: TV, movies, music, and books in one app instead of five. Find what is in your folders, play it in the browser, and get what is missing.
  image:
    light: /mediarr-mark-on-light.svg
    dark: /mediarr-mark-on-dark.svg
    alt: Mediarr logo
  actions:
    - theme: brand
      text: Get started
      link: /getting-started
    - theme: alt
      text: See the interface
      link: /interface
    - theme: alt
      text: View on GitHub
      link: https://github.com/brandenk514/Mediarr

features:
  - icon: ▶️
    title: Plays in the browser
    details: A video player with subtitles and next episode, a music player, and a reader for EPUB and PDF. Mediarr remembers each person's place.
  - icon: 🔭
    title: Discover and request
    details: See what is trending and coming soon, and ask for a title. Admins approve requests, and Mediarr looks for the files.
  - icon: 🧩
    title: Modular by design
    details: Every media type is a module with a shared contract — TV (Sonarr parity), movies (Radarr), music (Lidarr), and books (Readarr) — mounted by one server and one UI.
  - icon: 🐳
    title: Self-hosted in one command
    details: Postgres 18, Redis 8, the API server, and the web UI run from a single Docker Compose file. Your library and your data stay on your hardware.
  - icon: 🔐
    title: Verifiable releases
    details: Multi-arch Docker images signed keylessly with cosign, an SPDX SBOM attached to every release, and verification commands any third party can run.
  - icon: 🧪
    title: Gated like production code
    details: Built with AI assistance under human review — lint, types, tests, CodeQL, dependency audits, and upgrade-path testing run on every change, before and after merge.
---