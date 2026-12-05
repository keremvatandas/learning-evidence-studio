// A file of its own because the docs' Content-Security-Policy allows no inline script.
// validatorUrl: null stops Swagger UI from sending the document to its public validator.
window.ui = SwaggerUIBundle({
  url: '/api/openapi.json',
  dom_id: '#swagger-ui',
  validatorUrl: null,
})
