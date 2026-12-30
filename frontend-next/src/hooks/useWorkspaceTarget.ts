import { useCatalog, useTemplates } from '@/hooks/useApi';
import { targetFromWorkspace } from '@/lib/target';
import { templateIcon } from '@/lib/templates';
import type { Workspace } from '@/types';

/** Turns a workspace into its target, with its template's name and logo as
 *  far as they are loaded. */
export function useWorkspaceTarget() {
  const templates = useTemplates();
  const catalog = useCatalog();
  return (workspace: Workspace) => {
    const template = templates.data?.data.find((tpl) => tpl.name === workspace.templateRef);
    return targetFromWorkspace(workspace, template, templateIcon(template, catalog.data?.data));
  };
}
