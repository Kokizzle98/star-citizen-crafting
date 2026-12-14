'use server'

import { revalidatePath } from 'next/cache'
import { createSupabaseServerClient } from '@/lib/supabase/server'

// The database functions check SYSTEM_ADMIN themselves (desktop_require_admin); these
// actions only forward the choice. A non-admin call fails in the database.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function value(formData: FormData, key: string): string {
  const v = formData.get(key)
  return typeof v === 'string' ? v : ''
}

export async function setDesktopAccess(formData: FormData): Promise<void> {
  const userId = value(formData, 'userId')
  const choice = value(formData, 'choice')
  const states: Record<string, [boolean, boolean]> = {
    freigeben: [true, false],
    entziehen: [false, false],
    sperren: [true, true],
    entsperren: [true, false],
  }
  if (!UUID_RE.test(userId) || !(choice in states)) return
  const [approved, blocked] = states[choice]
  const supabase = createSupabaseServerClient()
  const { error } = await supabase.rpc('desktop_admin_set_access', {
    p_user_id: userId, p_approved: approved, p_blocked: blocked,
  })
  if (error) throw new Error('DESKTOP_ADMIN_SET_ACCESS_FAILED')
  revalidatePath('/admin/desktop')
}

export async function revokeDesktopDevice(formData: FormData): Promise<void> {
  const deviceId = value(formData, 'deviceId')
  if (!UUID_RE.test(deviceId)) return
  const supabase = createSupabaseServerClient()
  const { error } = await supabase.rpc('desktop_admin_revoke_device', { p_device_id: deviceId })
  if (error) throw new Error('DESKTOP_ADMIN_REVOKE_FAILED')
  revalidatePath('/admin/desktop')
}
