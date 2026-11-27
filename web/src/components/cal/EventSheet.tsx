import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { addonLabel, dateLong, jobTitle, statusLabel } from '../../lib/format';
import { MARK_WORD, markOf } from '../../lib/calendar';
import type { CustomerDetail, Job } from '../../lib/types';
import { useLoad } from '../../lib/useLoad';
import { deadlineSource, packageText } from '../../pages/JobPage';
import { jobPath } from '../JobRow';
import { Sheet } from '../Sheet';

export function EventSheet({ job, today, onClose }: { job: Job; today: string; onClose: () => void }) {
  // The contract has no single-job endpoint; the package comes from the customer's detail.
  const detail = useLoad(() => api<CustomerDetail>(`/customers/${job.customer_id}`), [job.customer_id]);
  const pkg = detail.data?.packages.find((p) => p.id === job.package_id) ?? null;
  const mark = markOf(job, today);
  const source = job.deadline_overridden ? '' : deadlineSource(job);

  let pkgText: string;
  if (detail.loading && !detail.data) pkgText = 'Ngambil data paket...';
  else if (detail.error) pkgText = `Gagal ambil paket: ${detail.error}`;
  else pkgText = packageText(pkg);

  return (
    <Sheet title={jobTitle(job)} onClose={onClose}>
      {(mark === 'late' || mark === 'today' || mark === 'done') && (
        <div>
          <span className={`tag ${mark === 'done' ? 'done' : mark}`}>{MARK_WORD[mark]}</span>
        </div>
      )}
      <dl className="ev-facts">
        <dt>Pelanggan</dt>
        <dd>{job.customer_name}</dd>
        <dt>Add-on</dt>
        <dd>{addonLabel[job.addon]}</dd>
        <dt>Status</dt>
        <dd>{statusLabel[job.status]}</dd>
        <dt>Deadline</dt>
        <dd>
          {job.deadline_date ? dateLong(job.deadline_date) : 'Belum ada'}
          {job.deadline_date && (job.deadline_time ? `, ${job.deadline_time}` : ', tanpa jam')}
          <span className="ev-src">
            {job.deadline_overridden ? 'Diatur manual.' : 'Dihitung otomatis dari add-on.'}
            {source && ` ${source}`}
          </span>
        </dd>
        <dt>Paket</dt>
        <dd>{pkgText}</dd>
      </dl>
      <Link to={jobPath(job)} className="btn primary block">
        Buka video
      </Link>
      {job.status === 'delivered' ? (
        <p className="ok-note">Video ini udah selesai, jadi deadline-nya gak bisa dipindah di kalender.</p>
      ) : (
        <p className="ok-note">
          Mau pindah deadline? Tahan videonya di kalender lalu geser, atau buka video lalu pilih Ubah deadline.
        </p>
      )}
    </Sheet>
  );
}
