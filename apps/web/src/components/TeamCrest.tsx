'use client';

import { useState } from 'react';

export function TeamCrest({
  name,
  shortName,
  img,
  size = 34,
}: {
  name: string;
  shortName: string;
  img?: string | null;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);

  if (img && !failed) {
    return (
      <img
        src={img}
        alt={`${name} crest`}
        width={size}
        height={size}
        className="team-crest-img"
        style={{ width: size, height: size }}
        loading="lazy"
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <span
      className="team-crest-fallback"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {shortName.slice(0, 4)}
    </span>
  );
}
