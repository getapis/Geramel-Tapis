// Public settings for the site and the admin page.
// The Supabase "anon" key is designed to be public: the database's
// row-level security rules (supabase/schema.sql) decide what it can do.
// Never put the service_role key here.
window.GIP_CONFIG = {
  supabaseUrl: "https://iwdigntoneuxzgdtuzfl.supabase.co",
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml3ZGlnbnRvbmV1eHpnZHR1emZsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY2MjQ5MzQsImV4cCI6MjExMjIwMDkzNH0.SXOhQl-GYH_vM4D052yRvIxcwVIo2yxMEQzhwMgjRvE",
  // Formspree keeps emailing you every new enquiry, alongside Supabase.
  formspreeUrl: "https://formspree.io/f/mqerlkbp"
};
