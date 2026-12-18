# PitchStats Scanner PWA

Standalone mobile-first Cricket Scorecard OCR & Auto-Sync PWA built for **PitchStats Pro**.

## Quick Setup (Phone Friendly)
1. **Supabase SQL**: Open Supabase SQL Editor, paste `supabase/migrations/001_pitchstats_scanner.sql`, and click **Run**.
2. **Supabase Auth**: Enable Email/Password provider in Authentication -> Providers. Copy your **Project URL** and **Public Anon Key** (NEVER copy `service_role`).
3. **Host Scanner**: Upload all files in this folder to a GitHub repo and enable **GitHub Pages** (or drop on Netlify).
4. **Install PWA**: Open the HTTPS URL in Chrome on Android -> ⋮ menu -> **Add to Home screen / Install app**.
5. **Connect Both Apps**:
   - In **PitchStats Scanner -> Settings**, enter Supabase Project URL + Public Anon Key and sign in.
   - In **PitchStats Pro -> 📡 Sync**, enter the same Supabase URL + Public Anon Key, sign in with the same account, and tap **Link Matches** once.
