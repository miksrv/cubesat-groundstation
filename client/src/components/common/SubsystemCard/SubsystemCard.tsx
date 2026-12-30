import React from 'react'
import { Container, Skeleton } from 'simple-react-ui-kit'

import type { SubsystemStatus } from '../../../utils/subsystemStatus'
import StatusBadge from '../StatusBadge/StatusBadge'

import styles from './SubsystemCard.module.scss'

interface Props {
    title: string
    /** Nothing has arrived yet: a placeholder instead of rows of dashes. */
    loading: boolean
    health: SubsystemStatus
    /** The line beside the badge, when the verdict's own words will not do. */
    detail?: string
    children: React.ReactNode
}

/** One subsystem's card: its rows, and its health along the bottom edge. */
const SubsystemCard: React.FC<Props> = ({ title, loading, health, detail = health.detail, children }) => (
    <Container
        title={title}
        className={styles.panel}
    >
        {loading ? (
            <Skeleton style={{ height: '200px', width: '100%' }} />
        ) : (
            <div className={styles.body}>
                {children}
                <div className={styles.footer}>
                    <span className={styles.footerLabel}>{detail}</span>
                    <StatusBadge
                        status={health.status}
                        label={health.status === 'OK' ? 'NOMINAL' : undefined}
                    />
                </div>
            </div>
        )}
    </Container>
)

export default SubsystemCard
