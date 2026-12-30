import React from 'react'
import { Container } from 'simple-react-ui-kit'

import { formatAge } from '../../utils/age'
import StatRow from '../common/StatRow/StatRow'

import styles from './FieldReadingsWidget.module.scss'

interface Props {
    title: string
    /** Null values are shown as a dash: the satellite did not say. */
    rows: Array<{ label: string; value: string | null }>
    /** Epoch seconds the readings were taken, or null when there are none. */
    at: number | null
    now: number
}

/**
 * Readings the satellite sends only when it is asked, so their age matters as
 * much as their values and is always beside them.
 */
const FieldReadingsWidget: React.FC<Props> = ({ title, rows, at, now }) => (
    <Container
        title={title}
        className={styles.panel}
    >
        <div className={styles.rows}>
            {rows.map(({ label, value }) => (
                <StatRow
                    key={label}
                    label={label}
                    value={value ?? '—'}
                    mono
                />
            ))}
        </div>
        <div className={styles.footer}>
            {at != null ? `Measured ${formatAge(now - at)}` : 'Sent on request: ask with Quick Commands'}
        </div>
    </Container>
)

export default FieldReadingsWidget
