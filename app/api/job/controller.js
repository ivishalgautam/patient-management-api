"use strict";
import { QueryTypes } from "sequelize";
import { z } from "zod";
import { sequelize } from "../../db/postgres.js";
import { getBoss } from "../../jobs/queue.js";
import { notFound } from "../../lib/app-error.js";

const listQuery = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  queue: z.string().optional(),
});

// pg-boss moves finished jobs, failed ones included, from pgboss.job to
// pgboss.archive after its archive interval (12 hours by default). Reading
// only pgboss.job made real failures vanish from this screen the same day,
// so both tables are listed.
const FAILED_JOBS = `
  SELECT id, name, data, output, retry_count, created_on, completed_on, false AS archived
    FROM pgboss.job WHERE state = 'failed'
  UNION ALL
  SELECT id, name, data, output, retry_count, created_on, completed_on, true AS archived
    FROM pgboss.archive WHERE state = 'failed'`;

// Failed background jobs (after all retries), newest first. Practice users
// only see jobs that carry their practiceId.
const listFailed = async (req, reply) => {
  const { page, limit, queue } = listQuery.parse(req.query);
  const where = ["true"];
  const params = { limit, offset: (page - 1) * limit };
  if (!req.ctx.isPlatformAdmin) {
    where.push(`data->>'practiceId' = :practiceId`);
    params.practiceId = req.ctx.practiceId;
  }
  if (queue) {
    where.push(`name = :queue`);
    params.queue = queue;
  }
  const rows = await sequelize.query(
    `SELECT id, name AS queue, data, output, retry_count, created_on, completed_on,
            count(*) OVER()::int AS total
       FROM (${FAILED_JOBS}) failed WHERE ${where.join(" AND ")}
      ORDER BY completed_on DESC NULLS LAST LIMIT :limit OFFSET :offset`,
    { replacements: params, type: QueryTypes.SELECT },
  );
  return reply.ok(
    rows.map(({ total, ...job }) => job),
    { meta: { page, limit, total: rows[0]?.total ?? 0 } },
  );
};

const retry = async (req, reply) => {
  const id = z.string().uuid().parse(req.params.id);
  const [job] = await sequelize.query(
    `SELECT id, name, data, archived FROM (${FAILED_JOBS}) failed WHERE id = :id`,
    { replacements: { id }, type: QueryTypes.SELECT },
  );
  if (!job || (!req.ctx.isPlatformAdmin && job.data?.practiceId !== req.ctx.practiceId)) {
    throw notFound("Failed job not found.");
  }
  if (!job.archived) {
    await getBoss().retry(job.name, job.id);
    return reply.ok({ id: job.id }, { message: "Job queued for retry." });
  }
  // An archived job can't be retried in place: send its payload again as a
  // new job and drop the archived copy so it leaves the failed list.
  const newId = await getBoss().send(job.name, job.data);
  await sequelize.query(`DELETE FROM pgboss.archive WHERE id = :id`, { replacements: { id } });
  return reply.ok({ id: newId }, { message: "Job queued for retry." });
};

export default { listFailed, retry };
