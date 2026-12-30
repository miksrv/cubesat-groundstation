/** How long ago, to the precision somebody acts on: `12 s ago`, `4 min ago`. */
export const formatAge = (seconds: number): string => {
    const age = Math.max(0, Math.round(seconds))
    if (age < 120) {
        return `${age} s ago`
    }
    return age < 7200 ? `${Math.floor(age / 60)} min ago` : `${Math.floor(age / 3600)} h ago`
}
