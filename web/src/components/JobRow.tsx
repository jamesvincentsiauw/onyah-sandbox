import { Link } from 'react-router-dom';
import { addonLabel, dateShort, jobTitle, statusLabel, todayYmd, urgencyOf } from '../lib/format';
import type { Job } from '../lib/types';

export function jobPath(job: Job) {
  return `/pelanggan/${job.customer_id}/video/${job.id}`;
}

type Props = {
  job: Job;
  // In a list already grouped by day the date is redundant; elsewhere the left column shows it.
  showDate?: boolean;
  showCustomer?: boolean;
  // Extra fact for this list only, e.g. "Satuan" on a customer page.
  note?: string;
};

export function JobRow({ job, showDate = false, showCustomer = true, note }: Props) {
  const today = todayYmd();
  const urgency = urgencyOf(job, today);

  let timeText: string;
  let soft = false;
  if (!job.deadline_date) {
    timeText = 'Belum ada deadline';
    soft = true;
  } else if (showDate) {
    timeText = dateShort(job.deadline_date) + (job.deadline_time ? `\n${job.deadline_time}` : '');
  } else if (job.deadline_time) {
    timeText = job.deadline_time;
  } else {
    timeText = 'Tanpa jam';
    soft = true;
  }

  return (
    <Link to={jobPath(job)} className="job">
      <div className={'job-time' + (soft ? ' soft' : '')} style={{ whiteSpace: 'pre-line' }}>
        {timeText}
      </div>
      <div className="grow">
        <div className="job-title ellipsis">{jobTitle(job)}</div>
        <div className="job-meta">
          {showCustomer && <span>{job.customer_name}</span>}
          <span className="addon">{addonLabel[job.addon]}</span>
          {note && <span>{note}</span>}
          <span>{statusLabel[job.status]}</span>
          {urgency === 'late' && <span className="tag late">Telat</span>}
          {urgency === 'today' && <span className="tag today">Hari ini</span>}
        </div>
      </div>
    </Link>
  );
}
