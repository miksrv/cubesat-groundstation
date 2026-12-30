import { useEffect } from 'react'

/** Closes an overlay on Escape: the key that gets out of every dialog. */
export const useEscape = (onClose: () => void): void => {
    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                onClose()
            }
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
    }, [onClose])
}
