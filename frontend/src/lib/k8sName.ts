// DNS-1123 label. `-` is escaped: HTML `pattern` compiles with the `v` flag,
// where an unescaped `-` in a class is invalid and the check is silently skipped.
export const K8S_NAME_PATTERN = '[a-z0-9]([\\-a-z0-9]*[a-z0-9])?';
