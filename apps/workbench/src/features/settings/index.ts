// Public entry of the settings feature. Code in other features imports only from this file (the app's router loads the pages directly).
// What 今天 needs to list an operation whose result is unknown: which object it was about, read under the same key as 结果未知的操作.
export { useOriginRead } from "./operationOrigin";
export { originText, receiptOrigin, type ReceiptFacts } from "./operationsPresentation";
