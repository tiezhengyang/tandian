function createApimartFetch(transport, onFailure) {
  function recordFailure() {
    try {
      onFailure();
    } catch {
      console.error('APIMart 请求失败计数写入失败。');
    }
  }
  return async function observedFetch(url, options) {
    let response;
    try {
      response = await transport(url, options);
    } catch (error) {
      recordFailure();
      throw error;
    }
    if (!response.ok) recordFailure();
    return response;
  };
}

module.exports = { createApimartFetch };
