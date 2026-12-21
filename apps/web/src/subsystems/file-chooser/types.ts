interface ChoiceAnchor {
  returnFocus?: HTMLElement | null;
}

export interface DirectoryChoiceRequest extends ChoiceAnchor {
  kind: 'directory';
  initialPath?: string;
}

export interface ProjectFileChoiceRequest extends ChoiceAnchor {
  kind: 'project-file';
  projectId: string;
  /** A project-relative autocomplete option the user has explicitly chosen. */
  suggestedRelativePath?: string;
  initialPath?: string;
  extensions?: readonly string[];
}

export interface OpenFilesChoiceRequest extends ChoiceAnchor {
  kind: 'open-files';
  /** Standard file input accept values: '.json', 'application/json', 'image/*', etc. */
  accept?: readonly string[];
  multiple?: boolean;
  maxFileBytes?: number;
  maxFiles?: number;
}

export type FileChoiceRequest = DirectoryChoiceRequest | ProjectFileChoiceRequest | OpenFilesChoiceRequest;
export type FileChoiceError = 'busy' | 'unavailable' | 'invalid-selection' | 'unsupported-location' | 'permission' | 'too-large' | 'too-many';
export type FileChoiceFailure =
  | { status: 'cancelled' }
  | { status: 'error'; reason: FileChoiceError; reported?: true };

type FileChoiceSelection<T extends FileChoiceRequest> =
  T extends DirectoryChoiceRequest ? { status: 'selected'; path: string }
    : T extends ProjectFileChoiceRequest ? { status: 'selected'; relativePath: string }
      : T extends OpenFilesChoiceRequest ? { status: 'selected'; files: File[] }
        : never;

export type FileChoiceResult<T extends FileChoiceRequest = FileChoiceRequest> =
  FileChoiceSelection<T> | FileChoiceFailure;
