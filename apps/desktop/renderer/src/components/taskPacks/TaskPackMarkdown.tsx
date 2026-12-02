import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import "./TaskPackMarkdown.css";

export function TaskPackMarkdown({ markdown, className, localDocument }: {
  markdown: string;
  className: string;
  localDocument: boolean;
}) {
  return <div className={`cf-task-pack-markdown ${className}`}>
    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml={localDocument}
      disallowedElements={localDocument ? ["img", "a"] : undefined} unwrapDisallowed={localDocument}>
      {markdown}
    </ReactMarkdown>
  </div>;
}
