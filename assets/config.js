// Your Supabase project's details (Supabase → Project Settings → API).
// The anon key is meant to be public: the database's security rules decide what it can see,
// and they only let in the emails listed in the allowed_users table.
// Never put the service_role key here; that one belongs only in GitHub secrets.
//
// Leave both empty to run in demo mode with sample data.
window.GF_CONFIG = {
  supabaseUrl: "https://arrhouvkytzlgszqbbbn.supabase.co",       // e.g. "https://abcdefghijkl.supabase.co"
  supabaseAnonKey: "sb_publishable_LFUBuIAn94-qUwRplfBpHw_o6VWpV6e"    // e.g. "eyJhbGciOi..."
};
