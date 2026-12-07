# Supabase setup (about 10 minutes)

The site works without this: the contact form keeps sending through Formspree.
Supabase adds a saved record of every lead and the admin page (`/admin.html`).

1. **Create a project.** Go to supabase.com, sign in with *your own* account, choose New project (Free plan is fine). Pick the Singapore or Sydney region.
2. **Run the schema.** Open SQL Editor, choose New query, paste all of `supabase/schema.sql`, then Run. It creates `leads`, `testimonials` and `admins`, plus the security rules, and adds the 4 current testimonials.
3. **Turn off public sign-ups.** Go to Authentication → Sign In / Providers and switch off "Allow new users to sign up". Only you need an account.
4. **Create your login.** Go to Authentication → Users → Add user → Create new user. Enter your email and a strong password, and tick Auto Confirm.
5. **Make that login an admin.** In the SQL Editor, run this with your email:
   ```sql
   insert into public.admins (user_id)
   select id from auth.users where email = 'you@example.com'
   on conflict do nothing;
   ```
6. **Connect the site.** Go to Project Settings → API and copy the Project URL and the `anon` `public` key into `js/config.js`. Never copy the `service_role` key.
7. Open `admin.html`, sign in, and send a test enquiry from the site. It should appear live.

## How it's protected
- Visitors can't read the `leads` table at all. They can only call `submit_lead()`, which checks the input, drops honeypot (bot) submissions, and allows at most 3 messages per email per hour and 30 per hour site-wide.
- Only accounts in `admins` can read or change leads and testimonials.
- The anon key in `config.js` is meant to be public. The rules above are what keep the data safe.
