import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

export async function createClient() {
  const cookieStore = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options as Parameters<typeof cookieStore.set>[2])
            );
          } catch {
            // called from a Server Component — middleware refreshes the session instead
          }
        },
      },
    }
  );
}

/**
 * Current user + their members row, or null when logged out.
 *
 * v23: a number the register did not know is an applicant until the office lets them in. Every page of the app
 * sends an applicant to /join; only /join itself asks for the row with { applicant: true }.
 */
export async function currentMember(opts?: { applicant?: boolean }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const first = await supabase
    .from("members")
    .select("id, name, phone, roles, active, inbox_access, access")
    .eq("auth_id", user.id)
    .single();
  let member: { id: string; name: string; phone: string | null; roles: string[] | null; active: boolean; inbox_access: boolean | null; access?: string } | null = first.data;
  if (first.error && !member) {
    // before migration v23 has been run there is no access column — read the row the old way
    const old = await supabase.from("members").select("id, name, phone, roles, active, inbox_access").eq("auth_id", user.id).single();
    member = old.data;
  }
  if (member && member.access === "applicant" && !opts?.applicant) redirect("/join");
  return member;
}
