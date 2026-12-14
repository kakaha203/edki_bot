export {}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebApp
    }
  }

  interface TelegramWebApp {
    initData?: string
    version?: string
    colorScheme?: 'light' | 'dark'
    initDataUnsafe?: {
      user?: {
        id?: number
        first_name?: string
        last_name?: string
        username?: string
        photo_url?: string
      }
    }
    themeParams?: Record<string, string>
    CloudStorage?: {
      getItem: (key: string, callback: (error: string | null, value?: string) => void) => void
      setItem: (key: string, value: string, callback: (error: string | null, success?: boolean) => void) => void
      removeItem: (key: string, callback: (error: string | null, success?: boolean) => void) => void
      getKeys: (callback: (error: string | null, keys?: string[]) => void) => void
    }
    HapticFeedback?: {
      impactOccurred: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void
      notificationOccurred: (type: 'error' | 'success' | 'warning') => void
    }
    ready: () => void
    expand: () => void
  }
}
