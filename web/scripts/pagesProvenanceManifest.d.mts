export const REQUIRED_PAGES_FILES: readonly string[];

export interface PagesProvenanceFileEntry {
  path: string;
  sha256: string;
  bytes: number;
}

export interface PagesProvenanceManifest {
  schemaVersion: 1;
  source: {
    commitSha: string;
    treeSha: string;
  };
  webVersion: string;
  ci: {
    runId: string;
    runAttempt: string;
    environment: string;
  };
  fileCount: number;
  files: PagesProvenanceFileEntry[];
}

export function validateRelativeArtifactPath(relPath: string): string;
export function sha256File(filePath: string): { sha256: string; bytes: number };
export function collectDistFiles(distDir: string): string[];

export function generatePagesProvenanceManifest(options: {
  distDir: string;
  outputDir: string;
  commitSha: string;
  treeSha: string;
  webVersion: string;
  runId?: string;
  runAttempt?: string;
  environment?: string;
}): {
  manifest: PagesProvenanceManifest;
  sha256SumsPath: string;
  manifestJsonPath: string;
};

export function verifyPagesProvenanceManifest(options: {
  distDir: string;
  manifestDir: string;
  expectedCommitSha?: string;
  expectedTreeSha?: string;
}): {
  verifiedCount: number;
  commitSha: string;
  treeSha: string;
  webVersion: string;
};
