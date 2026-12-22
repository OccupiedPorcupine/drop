import { useEffect, useState } from 'react'
import type { ThemePref } from '../prefs.ts'

/** Dark unless the pref, or the system when following it, says light. */
export function resolveTheme(pref: ThemePref, systemPrefersLight: boolean): 'dark' | 'light' {
  if (pref === 'system') return systemPrefersLight ? 'light' : 'dark'
  return pref
}

const LIGHT_QUERY = '(prefers-color-scheme: light)'

export function useApplyTheme(pref: ThemePref): 'dark' | 'light' {
  const [systemLight, setSystemLight] = useState(() => window.matchMedia(LIGHT_QUERY).matches)

  useEffect(() => {
    const query = window.matchMedia(LIGHT_QUERY)
    const onChange = () => setSystemLight(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  const theme = resolveTheme(pref, systemLight)
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    document.documentElement.style.colorScheme = theme
  }, [theme])
  return theme
}
