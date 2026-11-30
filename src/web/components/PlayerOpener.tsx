// Pressing play opens the player view on every device (in Drive, Drive is the player).
import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { isDriving } from '../lib/driving'
import { isTesla } from '../lib/format'
import { useLayout } from '../lib/hooks'
import { OPEN_PLAYER } from '../store/player'

export function PlayerOpener() {
  const nav = useNavigate()
  const loc = useLocation()
  const layout = useLayout()
  useEffect(() => {
    const open = () => {
      if (layout === 'drive') return // Drive is already the player
      if (isTesla() && isDriving()) return // stepped out of Drive while driving: just the compact bar
      if (loc.pathname !== '/now') nav('/now')
    }
    window.addEventListener(OPEN_PLAYER, open)
    return () => window.removeEventListener(OPEN_PLAYER, open)
  }, [nav, loc.pathname, layout])
  return null
}
