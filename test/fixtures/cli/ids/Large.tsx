export default function Large() {
  return <div dangerouslySetInnerHTML={{ __html: "<p>row</p>".repeat(4000) }} />;
}
