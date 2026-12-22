import { LiveMatchDetailClient } from '@/components/LiveMatchDetailClient';

export default async function LiveMatchPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <LiveMatchDetailClient matchId={id} />;
}
