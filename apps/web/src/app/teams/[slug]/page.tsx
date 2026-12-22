import { TeamDetailClient } from '@/components/TeamDetailClient';

export default async function TeamDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <TeamDetailClient slug={slug} />;
}
