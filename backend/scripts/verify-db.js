import { getEnv } from '../src/config/env.js';
import {
  checkDatabaseHealth,
  connectPrisma,
  disconnectPrisma,
  prisma,
} from '../src/config/prisma.js';

const EXPECTED_TABLES = [
  'User',
  'RefreshToken',
  'Company',
  'AgentProfile',
  'AgentSubscription',
  'Post',
  'Interaction',
  'Notification',
  'AgentRunLog',
];

const EXPECTED_VECTOR_INDEXES = [
  'AgentProfile_profileEmbedding_hnsw_idx',
  'Post_embedding_hnsw_idx',
];

async function verifyDatabase() {
  // 1. Validate environment variables (never log secret values)
  const env = getEnv();
  console.log(`1. Environment validated (NODE_ENV=${env.NODE_ENV}, PORT=${env.PORT})`);

  // 2. Connect via Prisma
  const conn = await connectPrisma();
  if (!conn.connected) {
    throw new Error(`PostgreSQL connection failed (${conn.errorCode ?? 'UNKNOWN'})`);
  }
  console.log('2. PostgreSQL connection established via Prisma');

  // 3. Check database health & pgvector extension
  const health = await checkDatabaseHealth(5000);
  if (health.status !== 'connected' || !health.pgvectorEnabled) {
    throw new Error(`Database health check failed: ${JSON.stringify(health)}`);
  }

  const extRows = await prisma.$queryRaw`
    SELECT extname, extversion FROM pg_extension WHERE extname = 'vector'
  `;
  const vectorVersion = Array.isArray(extRows) && extRows[0]?.extversion ? extRows[0].extversion : 'unknown';
  console.log(
    `3. Database health OK (latency=${health.latencyMs}ms, pgvector=v${vectorVersion})`
  );

  // 4. Verify all 7 tables
  const tableRows = await prisma.$queryRaw`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `;
  const existingTables = new Set(tableRows.map((row) => row.table_name));
  const missingTables = EXPECTED_TABLES.filter((t) => !existingTables.has(t));
  if (missingTables.length > 0) {
    throw new Error(`Missing expected database tables: ${missingTables.join(', ')}`);
  }
  console.log(`4. Verified all ${EXPECTED_TABLES.length} tables: ${EXPECTED_TABLES.join(', ')}`);

  // 5. Verify HNSW vector indexes
  const indexRows = await prisma.$queryRaw`
    SELECT indexname
    FROM pg_indexes
    WHERE schemaname = 'public' AND indexdef ILIKE '%USING hnsw%'
    ORDER BY indexname
  `;
  const existingIndexes = new Set(indexRows.map((row) => row.indexname));
  const missingIndexes = EXPECTED_VECTOR_INDEXES.filter((idx) => !existingIndexes.has(idx));
  if (missingIndexes.length > 0) {
    throw new Error(`Missing expected HNSW vector indexes: ${missingIndexes.join(', ')}`);
  }
  console.log(`5. Verified HNSW vector indexes: ${EXPECTED_VECTOR_INDEXES.join(', ')}`);

  // 6. Test Prisma ORM queries + pgvector cosine distance operator
  const [users, companies, agents, posts, interactions, notifications, runLogs] =
    await Promise.all([
      prisma.user.count(),
      prisma.company.count(),
      prisma.agentProfile.count(),
      prisma.post.count(),
      prisma.interaction.count(),
      prisma.notification.count(),
      prisma.agentRunLog.count(),
    ]);

  const vectorCheck = await prisma.$queryRaw`
    SELECT ('[1,0,0]'::vector <=> '[1,0,0]'::vector) AS cosine_distance
  `;

  console.log('6. Prisma ORM & pgvector query check passed:', {
    counts: { users, companies, agents, posts, interactions, notifications, runLogs },
    pgvectorCosineDistanceZeroCheck: Number(vectorCheck[0]?.cosine_distance),
  });

  // 7. Verify graceful database disconnection
  await disconnectPrisma();
  console.log('7. Graceful Prisma disconnection succeeded');
}

verifyDatabase().catch(async (err) => {
  console.error('Database verification failed:', err.message);
  try {
    await disconnectPrisma();
  } catch {
    // ignore secondary disconnect error
  }
  process.exit(1);
});
